/*
 * This file is part of Betaflight.
 *
 * Betaflight is free software. You can redistribute this software
 * and/or modify this software under the terms of the GNU General
 * Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later
 * version.
 *
 * Betaflight is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 *
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public
 * License along with this software.
 *
 * If not, see <http://www.gnu.org/licenses/>.
 */

package betaflight.app.protocols.tcp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;

public class BetaflightTcpPluginTest {

    /**
     * Simulates an unreachable TCP handshake that blocks in Socket.connect() until
     * another thread closes the socket (or the test releases the latch).
     */
    private static final class BlockingSocket extends Socket {
        final CountDownLatch connectEntered = new CountDownLatch(1);
        private final CountDownLatch closedLatch = new CountDownLatch(1);
        private final AtomicBoolean closed = new AtomicBoolean(false);
        private final boolean throwOnClose;

        BlockingSocket(boolean throwOnClose) {
            this.throwOnClose = throwOnClose;
        }

        @Override
        public void connect(SocketAddress endpoint, int timeout) throws IOException {
            connectEntered.countDown();
            try {
                if (!closedLatch.await(10, TimeUnit.SECONDS)) {
                    throw new IOException("Timed out waiting for socket close");
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted", e);
            }
            if (throwOnClose) {
                throw new SocketException("Socket closed");
            }
        }

        @Override
        public void setSoTimeout(int timeout) {
            // No-op for JVM unit test
        }

        @Override
        public InputStream getInputStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public OutputStream getOutputStream() {
            return new ByteArrayOutputStream();
        }

        @Override
        public synchronized void close() {
            closed.set(true);
            closedLatch.countDown();
        }

        @Override
        public boolean isClosed() {
            return closed.get();
        }
    }

    @Test
    public void handleOnDestroyDoesNotBlockWhileConnectIsPending() throws Exception {
        BlockingSocket blockingSocket = new BlockingSocket(true);
        BetaflightTcpPlugin plugin = new BetaflightTcpPlugin(() -> blockingSocket);
        BetaflightTcpPlugin.Connection conn = plugin.connectionFor("main");
        assertTrue(conn.state.compareAndSet(
                BetaflightTcpPlugin.ConnectionState.DISCONNECTED,
                BetaflightTcpPlugin.ConnectionState.CONNECTING));

        ExecutorService worker = Executors.newSingleThreadExecutor();
        ExecutorService mainThreadSim = Executors.newSingleThreadExecutor();
        AtomicReference<Throwable> connectFailure = new AtomicReference<>();
        try {
            Future<?> connectFuture = worker.submit(() -> {
                try {
                    plugin.openSocket(conn, "10.255.255.1", 5761);
                } catch (Throwable t) {
                    connectFailure.set(t);
                }
            });

            assertTrue("Worker should enter Socket.connect()",
                    blockingSocket.connectEntered.await(2, TimeUnit.SECONDS));

            // Simulate Android main thread calling Bridge.onDestroy() -> handleOnDestroy().
            // Must return well below Android's 5 s ANR threshold.
            Future<?> destroyFuture = mainThreadSim.submit(plugin::handleOnDestroy);
            destroyFuture.get(500, TimeUnit.MILLISECONDS);

            // Pending connect must abort immediately when destroy closes the socket.
            connectFuture.get(2, TimeUnit.SECONDS);
            assertTrue("Pending socket should be closed by destroy", blockingSocket.isClosed());
            assertNotNull("Blocked connect should abort with SocketException", connectFailure.get());
            assertTrue("Plugin should be marked destroyed", plugin.isDestroyed());
        } finally {
            blockingSocket.close();
            worker.shutdownNow();
            mainThreadSim.shutdownNow();
        }
    }

    @Test
    public void disconnectAbortsPendingConnectWithoutWaitingForTimeout() throws Exception {
        BlockingSocket blockingSocket = new BlockingSocket(true);
        BetaflightTcpPlugin plugin = new BetaflightTcpPlugin(() -> blockingSocket);
        BetaflightTcpPlugin.Connection conn = plugin.connectionFor("main");
        assertTrue(conn.state.compareAndSet(
                BetaflightTcpPlugin.ConnectionState.DISCONNECTED,
                BetaflightTcpPlugin.ConnectionState.CONNECTING));

        ExecutorService worker = Executors.newSingleThreadExecutor();
        ExecutorService disconnectWorker = Executors.newSingleThreadExecutor();
        AtomicReference<Throwable> connectFailure = new AtomicReference<>();
        try {
            Future<?> connectFuture = worker.submit(() -> {
                try {
                    plugin.openSocket(conn, "10.255.255.1", 5761);
                } catch (Throwable t) {
                    connectFailure.set(t);
                }
            });

            assertTrue("Worker should enter Socket.connect()",
                    blockingSocket.connectEntered.await(2, TimeUnit.SECONDS));

            assertTrue(conn.state.compareAndSet(
                    BetaflightTcpPlugin.ConnectionState.CONNECTING,
                    BetaflightTcpPlugin.ConnectionState.DISCONNECTING));

            Future<?> disconnectFuture = disconnectWorker.submit(() -> plugin.disconnectConnection(conn));
            disconnectFuture.get(1, TimeUnit.SECONDS);
            connectFuture.get(1, TimeUnit.SECONDS);

            assertTrue("Socket should be closed", blockingSocket.isClosed());
            assertNotNull("Blocked connect should abort", connectFailure.get());
            assertEquals(BetaflightTcpPlugin.ConnectionState.DISCONNECTED, conn.state.get());
            assertNull(conn.socket);
        } finally {
            blockingSocket.close();
            worker.shutdownNow();
            disconnectWorker.shutdownNow();
        }
    }

    @Test
    public void openSocketDoesNotConnectWhenDestroyedMidHandshake() throws Exception {
        // Socket returns cleanly from connect() right as handleOnDestroy() closes it.
        BlockingSocket racingSocket = new BlockingSocket(false);
        BetaflightTcpPlugin plugin = new BetaflightTcpPlugin(() -> racingSocket);
        BetaflightTcpPlugin.Connection conn = plugin.connectionFor("main");
        assertTrue(conn.state.compareAndSet(
                BetaflightTcpPlugin.ConnectionState.DISCONNECTED,
                BetaflightTcpPlugin.ConnectionState.CONNECTING));

        ExecutorService worker = Executors.newSingleThreadExecutor();
        try {
            Future<Socket> connectFuture = worker.submit(
                    () -> plugin.openSocket(conn, "10.255.255.1", 5761));

            assertTrue("Worker should enter Socket.connect()",
                    racingSocket.connectEntered.await(2, TimeUnit.SECONDS));

            Thread cleanup = plugin.destroyConnections();
            assertNotNull(cleanup);
            cleanup.join(2_000);

            Socket result = connectFuture.get(2, TimeUnit.SECONDS);
            assertNull("Destroyed plugin must not complete connection", result);
            assertTrue(racingSocket.isClosed());
            assertEquals(BetaflightTcpPlugin.ConnectionState.DISCONNECTED, conn.state.get());
        } finally {
            racingSocket.close();
            worker.shutdownNow();
        }
    }

    @Test
    public void staleConnectFailureDoesNotCloseReplacementSocket() {
        BetaflightTcpPlugin plugin = new BetaflightTcpPlugin();
        BetaflightTcpPlugin.Connection conn = plugin.connectionFor("main");
        BlockingSocket staleSocket = new BlockingSocket(true);
        BlockingSocket activeSocket = new BlockingSocket(false);

        conn.socket = activeSocket;
        conn.state.set(BetaflightTcpPlugin.ConnectionState.CONNECTED);

        plugin.abortPendingSocket(conn, staleSocket);

        assertTrue("Stale socket must be closed", staleSocket.isClosed());
        assertFalse("Replacement socket must remain open", activeSocket.isClosed());
        assertSame(activeSocket, conn.socket);
        assertEquals(BetaflightTcpPlugin.ConnectionState.CONNECTED, conn.state.get());
    }
}
