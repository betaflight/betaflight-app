package betaflight.app.protocols.tcp;

import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Capacitor plugin that provides raw TCP socket functionality with thread safety,
 * robust resource management, and comprehensive error handling.
 *
 * Every connection-scoped call takes an optional "link" name (default "main"), so several
 * independent sockets can be open at once, e.g. MSP on one and MAVLink on another.
 * Connection-scoped events carry the link they belong to.
 */
@CapacitorPlugin(name = "BetaflightTcp")
public class BetaflightTcpPlugin extends Plugin {
    private static final String TAG = "BetaflightTcp";

    private static final String DEFAULT_LINK = "main";

    // Error messages
    private static final String ERROR_IP_REQUIRED = "IP address is required";
    private static final String ERROR_INVALID_PORT = "Invalid port number";
    private static final String ERROR_ALREADY_CONNECTED = "Already connected; please disconnect first";
    private static final String ERROR_NOT_CONNECTED = "Not connected to any server";
    private static final String ERROR_DATA_REQUIRED = "Data is required";
    private static final String ERROR_CONNECTION_LOST = "Connection lost";
    private static final String ERROR_CONNECTION_CLOSED = "Connection closed by peer";

    // Connection settings
    private static final int DEFAULT_TIMEOUT_MS = 30_000;
    // The handshake budget, as on the desktop (tcp.rs CONNECT_TIMEOUT): an unreachable host must fail
    // before the caller gives up on it, while this connect still holds the link's socketLock.
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int MIN_PORT = 1;
    private static final int MAX_PORT = 65535;

    enum ConnectionState {
        DISCONNECTED,
        CONNECTING,
        CONNECTED,
        DISCONNECTING,
        ERROR
    }

    /** One link's socket, streams, reader thread, state and locks. */
    static final class Connection {
        final String link;
        final AtomicReference<ConnectionState> state = new AtomicReference<>(ConnectionState.DISCONNECTED);
        final ReentrantLock socketLock = new ReentrantLock();
        final ReentrantLock writerLock = new ReentrantLock();

        volatile Socket socket;
        InputStream input;
        OutputStream output;
        Thread readerThread;
        volatile boolean readerRunning = false;

        Connection(String link) {
            this.link = link;
        }
    }

    @FunctionalInterface
    interface SocketFactory {
        Socket create();
    }

    private final Map<String, Connection> connections = new ConcurrentHashMap<>();
    private final SocketFactory socketFactory;
    private volatile boolean destroyed = false;

    public BetaflightTcpPlugin() {
        this(Socket::new);
    }

    BetaflightTcpPlugin(SocketFactory socketFactory) {
        this.socketFactory = socketFactory;
    }

    boolean isDestroyed() {
        return destroyed;
    }

    private static String linkOf(PluginCall call) {
        String link = call.getString("link");
        return (link == null || link.isEmpty()) ? DEFAULT_LINK : link;
    }

    Connection connectionFor(String link) {
        return connections.computeIfAbsent(link, Connection::new);
    }

    @PluginMethod
    public void connect(final PluginCall call) {
        call.setKeepAlive(true);
        final String ip = call.getString("ip");

        Integer portObj = call.getInt("port");
        final int port = (portObj != null) ? portObj : -1;

        if (ip == null || ip.isEmpty()) {
            call.reject(ERROR_IP_REQUIRED);
            call.setKeepAlive(false);
            return;
        }

        if (destroyed) {
            call.reject("Connection cancelled");
            call.setKeepAlive(false);
            return;
        }

        final Connection conn = connectionFor(linkOf(call));

        if (!conn.state.compareAndSet(ConnectionState.DISCONNECTED, ConnectionState.CONNECTING)) {
            call.reject(ERROR_ALREADY_CONNECTED);
            call.setKeepAlive(false);
            return;
        }

        new Thread(() -> {
            try {
                Socket connected = openSocket(conn, ip, port);
                if (connected == null) {
                    if (!destroyed) {
                        call.reject("Connection cancelled");
                    }
                    return;
                }

                if (destroyed) {
                    abortPendingSocket(conn, connected);
                    return;
                }

                JSObject result = new JSObject();
                result.put("success", true);
                call.resolve(result);
                Log.d(TAG, "[" + conn.link + "] Connected to " + ip + (port != -1 ? (":" + port) : ""));

                startReaderThread(conn);
            } catch (Exception e) {
                if (!destroyed) {
                    call.reject("Connection failed: " + e.getMessage());
                    Log.e(TAG, "[" + conn.link + "] Connection failed", e);
                }
            } finally {
                call.setKeepAlive(false);
            }
        }).start();
    }

    /**
     * Performs the blocking TCP handshake outside {@code conn.socketLock} so
     * {@link #disconnect} and {@link #handleOnDestroy} can abort it promptly via
     * {@link Socket#close()} without stalling the caller or main thread.
     */
    Socket openSocket(Connection conn, String ip, int port) throws IOException {
        Socket pendingSocket = socketFactory.create();
        conn.socketLock.lock();
        try {
            if (destroyed || conn.state.get() != ConnectionState.CONNECTING) {
                closeQuietly(pendingSocket);
                conn.state.compareAndSet(ConnectionState.CONNECTING, ConnectionState.DISCONNECTED);
                return null;
            }
            conn.socket = pendingSocket;
        } finally {
            conn.socketLock.unlock();
        }

        try {
            InetSocketAddress address = new InetSocketAddress(ip, port);
            pendingSocket.connect(address, CONNECT_TIMEOUT_MS);
            pendingSocket.setSoTimeout(DEFAULT_TIMEOUT_MS);

            conn.socketLock.lock();
            try {
                if (destroyed || conn.state.get() != ConnectionState.CONNECTING || conn.socket != pendingSocket) {
                    closeQuietly(pendingSocket);
                    if (conn.socket == pendingSocket) {
                        conn.socket = null;
                    }
                    conn.state.compareAndSet(ConnectionState.CONNECTING, ConnectionState.DISCONNECTED);
                    return null;
                }
                conn.input = pendingSocket.getInputStream();
                conn.output = pendingSocket.getOutputStream();
                conn.state.set(ConnectionState.CONNECTED);
                return pendingSocket;
            } finally {
                conn.socketLock.unlock();
            }
        } catch (IOException | RuntimeException e) {
            abortPendingSocket(conn, pendingSocket);
            throw e;
        }
    }

    void abortPendingSocket(Connection conn, Socket pendingSocket) {
        closeQuietly(pendingSocket);
        conn.socketLock.lock();
        try {
            if (conn.socket == pendingSocket) {
                closeResourcesInternal(conn);
                conn.state.compareAndSet(ConnectionState.CONNECTING, ConnectionState.DISCONNECTED);
            }
        } finally {
            conn.socketLock.unlock();
        }
    }

    @PluginMethod
    public void send(final PluginCall call) {
        String data = call.getString("data");
        if (data == null || data.isEmpty()) {
            call.reject(ERROR_DATA_REQUIRED);
            return;
        }
        final Connection conn = connections.get(linkOf(call));
        if (conn == null || conn.state.get() != ConnectionState.CONNECTED) {
            call.reject(ERROR_NOT_CONNECTED);
            return;
        }
        call.setKeepAlive(true);

        new Thread(() -> {
            conn.writerLock.lock();
            try {
                OutputStream output = conn.output;
                if (output == null || conn.state.get() != ConnectionState.CONNECTED) {
                    call.reject(ERROR_CONNECTION_LOST);
                    return;
                }
                byte[] payload = Base64.decode(data, Base64.NO_WRAP);
                output.write(payload);
                output.flush();

                JSObject result = new JSObject();
                result.put("success", true);
                call.resolve(result);
                Log.d(TAG, "[" + conn.link + "] Sent " + payload.length + " bytes");
            } catch (Exception e) {
                handleCommunicationError(conn, e, "Send failed", call);
            } finally {
                conn.writerLock.unlock();
                call.setKeepAlive(false);
            }
        }).start();
    }

    @PluginMethod
    public void receive(final PluginCall call) {
        // Deprecated by continuous reader (Task 2)
        call.reject("Continuous read active. Listen for 'dataReceived' events instead.");
    }

    @PluginMethod
    public void disconnect(final PluginCall call) {
        final Connection conn = connections.get(linkOf(call));
        ConnectionState current = conn == null ? ConnectionState.DISCONNECTED : conn.state.get();
        if (current == ConnectionState.DISCONNECTED) {
            JSObject result = new JSObject();
            result.put("success", true);
            call.resolve(result);
            return;
        }
        if (!conn.state.compareAndSet(current, ConnectionState.DISCONNECTING)) {
            call.reject("Invalid state for disconnect: " + current);
            return;
        }
        call.setKeepAlive(true);

        new Thread(() -> {
            try {
                disconnectConnection(conn);
                if (!destroyed) {
                    JSObject result = new JSObject();
                    result.put("success", true);
                    call.resolve(result);
                    Log.d(TAG, "[" + conn.link + "] Disconnected successfully");
                }
            } catch (Exception e) {
                conn.state.set(ConnectionState.ERROR);
                try {
                    disconnectConnection(conn);
                } catch (Exception ce) {
                    Log.e(TAG, "[" + conn.link + "] Cleanup error during disconnect", ce);
                }
                if (!destroyed) {
                    call.reject("Disconnect failed: " + e.getMessage());
                    Log.e(TAG, "[" + conn.link + "] Disconnect failed", e);
                }
            } finally {
                call.setKeepAlive(false);
            }
        }).start();
    }

    void disconnectConnection(Connection conn) {
        // Close socket before acquiring socketLock to abort any blocking connect().
        closeQuietly(conn.socket);
        conn.socketLock.lock();
        try {
            closeResourcesInternal(conn);
            conn.state.set(ConnectionState.DISCONNECTED);
        } finally {
            conn.socketLock.unlock();
        }
    }

    @PluginMethod
    public void getStatus(final PluginCall call) {
        Connection conn = connections.get(linkOf(call));
        ConnectionState current = conn == null ? ConnectionState.DISCONNECTED : conn.state.get();
        JSObject result = new JSObject();
        result.put("connected", current == ConnectionState.CONNECTED);
        result.put("state", current.toString());
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        destroyConnections();
        super.handleOnDestroy();
    }

    /**
     * Marks the plugin destroyed and closes all sockets off the main thread so
     * {@link #handleOnDestroy} never blocks on lock contention or reader joins.
     */
    Thread destroyConnections() {
        destroyed = true;
        List<Connection> active = new ArrayList<>(connections.values());
        connections.clear();
        if (active.isEmpty()) {
            return null;
        }
        for (Connection conn : active) {
            conn.state.set(ConnectionState.DISCONNECTING);
            conn.readerRunning = false;
        }
        Thread cleanupThread = new Thread(() -> {
            for (Connection conn : active) {
                disconnectConnection(conn);
            }
        }, "BetaflightTcp-Destroy");
        cleanupThread.setDaemon(true);
        cleanupThread.start();
        return cleanupThread;
    }

    private void startReaderThread(final Connection conn) {
        if (conn.readerThread != null && conn.readerThread.isAlive()) return;
        conn.readerRunning = true;
        final InputStream input = conn.input;
        conn.readerThread = new Thread(() -> {
            Log.d(TAG, "[" + conn.link + "] Reader thread started");
            try {
                byte[] buf = new byte[4096];
                while (conn.readerRunning && conn.state.get() == ConnectionState.CONNECTED) {
                    int read = input.read(buf);
                    if (read == -1) {
                        notifyDisconnectFromPeer(conn);
                        break;
                    }
                    if (read > 0) {
                        byte[] chunk = Arrays.copyOf(buf, read);
                        String b64 = Base64.encodeToString(chunk, Base64.NO_WRAP);
                        JSObject payload = new JSObject();
                        payload.put("link", conn.link);
                        payload.put("data", b64);
                        notifyListeners("dataReceived", payload);
                    }
                }
            } catch (Exception e) {
                if (conn.readerRunning) {
                    Log.e(TAG, "[" + conn.link + "] Reader thread error", e);
                    JSObject err = new JSObject();
                    err.put("link", conn.link);
                    err.put("error", e.getMessage());
                    notifyListeners("dataReceivedError", err);
                    handleCommunicationError(conn, e, "Receive failed", null);
                }
            } finally {
                Log.d(TAG, "[" + conn.link + "] Reader thread stopped");
            }
        }, "SocketReaderThread-" + conn.link);
        conn.readerThread.start();
    }

    private void notifyDisconnectFromPeer(Connection conn) {
        Log.d(TAG, "[" + conn.link + "] Peer closed connection");
        JSObject evt = new JSObject();
        evt.put("link", conn.link);
        evt.put("reason", "peer_closed");
        notifyListeners("connectionClosed", evt);
        conn.socketLock.lock();
        try {
            conn.state.set(ConnectionState.ERROR);
            closeResourcesInternal(conn);
            conn.state.set(ConnectionState.DISCONNECTED);
        } finally {
            conn.socketLock.unlock();
        }
    }

    private void stopReaderThread(Connection conn) {
        conn.readerRunning = false;
        Thread reader = conn.readerThread;
        if (reader != null) {
            // The reader closes its own connection on EOF or error; it must not wait on itself.
            if (reader != Thread.currentThread()) {
                try {
                    reader.interrupt();
                    reader.join(500);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
            conn.readerThread = null;
        }
    }

    private void closeResourcesInternal(Connection conn) {
        stopReaderThread(conn);
        closeQuietly(conn.input);
        conn.input = null;
        closeQuietly(conn.output);
        conn.output = null;
        closeQuietly(conn.socket);
        conn.socket = null;
    }

    static void closeQuietly(Closeable resource) {
        if (resource == null) {
            return;
        }
        try {
            resource.close();
        } catch (IOException ignored) {
            // Best-effort close during disconnect or destroy cleanup.
        }
    }

    private void handleCommunicationError(Connection conn, Exception error, String message, PluginCall call) {
        conn.socketLock.lock();
        try {
            conn.state.set(ConnectionState.ERROR);
            closeResourcesInternal(conn);
            conn.state.set(ConnectionState.DISCONNECTED);

            String fullMsg = message + ": " + (error != null ? error.getMessage() : "unknown error");
            if (call != null) {
                call.reject(fullMsg);
            } else {
                // No PluginCall available (e.g., background reader thread). Log the error.
                Log.e(TAG, "[" + conn.link + "] " + fullMsg, error);
            }
            Log.e(TAG, "[" + conn.link + "] " + message, error);
        } finally {
            conn.socketLock.unlock();
        }
    }

    private String truncateForLog(String data) {
        if (data == null) return "null";
        final int maxLen = 100;
        if (data.length() <= maxLen) return data;
        return data.substring(0, maxLen) + "... (" + data.length() + " chars)";
    }
}
