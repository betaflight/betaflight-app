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

/**
 * connection_session.ts: the interactive MSP session (#5889 task 10). It holds the session lease
 * of the connection manager and owns the life of a connection: the connect and disconnect, the
 * connect attempt and handshake timeouts, the failure path, the close of the link, the reboot
 * window and its reconnect loop, the dead-link check, the deeplink connect and the auto-select
 * listener. The handshake and the application work (serial_backend.ts) run inside the session:
 * they get the session hooks when a handshake starts, so serial_backend.ts does not import this
 * module.
 */
import { i18n } from "./localization";
import MSP from "./msp";
import MSPCodes from "./msp/MSPCodes";
import { mspHelper } from "./msp/MSPHelper";
import PortUsage from "./port_usage";
import Discovery from "./discovery";
import { isPersistentUsbBridge } from "./protocols/devices";
import { gui_log } from "./gui_log";
import { parseConnectDeeplink } from "./utils/connectDeeplink";
import { serial } from "./serial";
import {
    addressMatchesPath,
    describeAddress,
    isConnectable,
    isNetworkAddress,
    parseAddress,
    sameAddress,
    type ConnectableAddress,
    type ResolvedAddress,
} from "./device_address";
import { State as ConnPhase, type RebootTarget } from "./connection_state";
import type { Lease } from "./connection_manager";
import { EventBus } from "../components/eventBus";
import { useConnectionStore } from "../stores/connection";
import { DEFAULT_BAUDS, useDevicesStore } from "../stores/devices";
import { useDialogStore } from "../stores/dialog";
import { tabSwitchCleanup } from "./tab_adapters";
import { addTimeout, killAllIntervals, killAllTimeouts, removeTimeout } from "./timers";
import { useNavigationStore } from "../stores/navigation";
import {
    clearConnectionTimestamp,
    isCliOnlyMode,
    onOpen,
    onOpenVirtual,
    registerCliHotkey,
    resetApplication,
    teardownConnectionUi,
    type SessionHooks,
} from "./serial_backend";
import { getConnectionManager, getConnectionState } from "../stores/connectionInstances";

const logHead = "[CONNECTION-SESSION]";

// The reboot cycle that owns the open reboot window, or null. Only this cycle acts.
let currentCycle: RebootCycle | null = null;

const isConnected = () => getConnectionState().linkOpen;

// The intentional-disconnect flag — telling an intentional disconnect apart
// from an unexpected one (unplug / FC reboot / BLE drop) so we don't tear down
// twice — now lives in the connection state (getConnectionState().markIntentionalDisconnect /
// clearIntentionalDisconnect / consumeIntentionalDisconnect). Set in
// prepareDisconnect(), cleared on connect, consumed (read-and-reset) in onClosed().

const REBOOT_CONNECT_MAX_TIME_MS = 10000;
// The driven (BLE/manual) reconnect needs a longer window than the serial re-enumeration
// path: adapters like the SpeedyBee BLE bridge accept GATT connections while the FC is
// still booting and then drop them when the FC re-initializes the bridge partway through
// boot, so the first attempt(s) after a reboot are expected to fail before one sticks.
const REBOOT_CONNECT_MAX_TIME_DRIVEN_MS = 20000;
// BLE/manual links usually survive an FC reboot (the radio stays connected while only the
// MCU restarts), so no disconnect event fires and we must drive the disconnect/reconnect
// cycle ourselves. Wait for the reboot command to flush before dropping the stale link,
// then retry reconnecting on this cadence until the FC answers or the reboot window closes.
const REBOOT_FLUSH_DELAY_MS = 1500;
const REBOOT_RECONNECT_RETRY_MS = 1000;
// How long a silent link may stall in the MSP handshake during a reboot reconnect before
// it is dropped for the next retry. Short because the normal 10s handshake timeout would
// consume the whole reboot window (the retry loop skips ticks while a connection is open).
const REBOOT_HANDSHAKE_STALL_MS = 3000;
// The BLE link was kept open across the current reboot (softResetForReboot). While true,
// a stalled handshake keeps riding the known-good GATT session instead of dropping it.
// Cleared on any real transport close.
let rebootLinkKept = false;

// The session lease (connection_manager.ts). The session takes it at a connect and keeps it
// through a reboot window. endSessionIfOver() releases it.
let sessionLease: Lease | null = null;

/** @returns the session lease that the session holds, or a new one; null when another owner holds a lease */
function holdSessionLease(): Lease | null {
    if (!sessionLease || sessionLease !== getConnectionManager().session) {
        sessionLease = getConnectionManager().acquireSession("connection_session");
    }
    return sessionLease;
}

/**
 * Releases the session lease when the session is over: no reboot window is open, the link is
 * closed and no connect attempt is in flight. Call it after the close of the link started.
 */
function endSessionIfOver() {
    const state = getConnectionState();
    if (state.isRebootWindowOpen || state.linkOpen || useConnectionStore().connectingTo) {
        return;
    }
    sessionLease?.release();
    sessionLease = null;
}

/** Closes the link of the session through its lease. */
function closeSessionLink() {
    void sessionLease?.disconnect();
}

/**
 * Whether a target's transport never re-enumerates after an FC reboot (BLE, manual/TCP).
 * Such a link survives the reboot and gets no disconnect event, and with Auto-Connect off
 * there is nothing for the reconnect cycle to wait for.
 * @param target - the reboot target
 */
function isDrivenRebootTarget(target: RebootTarget | null): boolean {
    const address = target?.address;
    return address?.type === "bluetooth" || address?.type === "manual";
}

/**
 * Whether the link to this target stays open across an FC reboot and must be dropped by the
 * reconnect cycle itself for serial ports behind a USB-UART bridge.
 * @param target - the reboot target
 */
function linkSurvivesReboot(target: RebootTarget | null): boolean {
    const device = target?.device;
    return Boolean(device && isPersistentUsbBridge(device.vendorId, device.productId));
}

/**
 * Record the device that a reboot waits for, while it is still listed. This is the address of the
 * open link: during a manual link, a device event can move the selection to another device. The
 * selection is used only when no link is open (a CLI save closes the port before the reboot).
 * @returns the reboot target for ConnectionState.requestReboot
 */
function snapshotRebootTarget(): RebootTarget {
    const devicesStore = useDevicesStore();
    const connectedTo = useConnectionStore().connectedTo;
    return {
        address: connectedTo ?? devicesStore.resolvedSelection(),
        device: Discovery.describeDevice(connectedTo ?? devicesStore.selected),
    };
}

/**
 * Open the reboot window for the selected device. Driven (BLE/manual) reboots get the longer
 * window, serial re-enumeration keeps the original. The window and the target are recorded
 * once per reboot, so the loop, the dialog and the dialog suppression read the same values.
 * @param target - the reboot target; by default, recorded now
 */
function openRebootWindow(target: RebootTarget = snapshotRebootTarget()) {
    const windowMs = isDrivenRebootTarget(target) ? REBOOT_CONNECT_MAX_TIME_DRIVEN_MS : REBOOT_CONNECT_MAX_TIME_MS;
    getConnectionState().requestReboot(windowMs, target);
}

/** What the handshake asks of the session (serial_backend.ts). */
const sessionHooks: SessionHooks = {
    abort: (messageKey) => abortConnection(messageKey),
    startHandshakeTimeout: () => setConnectionTimeout(),
    stopHandshakeTimeout: () => removeTimeout("connecting"),
    disconnect: () => connectDisconnect(),
    onLinkTimeout: () => handleConnectionTimeout(),
    dropTabAfterReconnect: () => dropTabAfterReconnect(),
};

function connectHandler(event: Event) {
    // Before onOpen: its MSP handshake can abort synchronously, and abortConnection reads
    // this flag to decide whether the failure reaches the user.
    const { detail } = event as CustomEvent<unknown>;
    if (detail) {
        removeTimeout("connectAttempt"); // the link opened: the pre-open watchdog is not needed
        getConnectionState().setLinkOpen(true);
    }
    onOpen(detail, sessionHooks);
}

// The virtual link is up at once: the virtual FC needs no MSP handshake.
function openVirtual() {
    removeTimeout("connectAttempt");
    getConnectionState().setLinkOpen(true);
    onOpenVirtual(sessionHooks);
}

/**
 * Tears down the UI of the connection. First it ends the operation inside the session (the OSD
 * font upload), because the link is gone. switchTab is silently rejected while an operation lease
 * is held, which would leave a blank content area. This ends only a child lease of the session,
 * never the lease of another owner. The session lease stays for a reboot window.
 */
function teardownSessionUi() {
    getConnectionManager().endSessionOperation();
    teardownConnectionUi();
}

function disconnectHandler(event: Event) {
    onClosed((event as CustomEvent<unknown>).detail);
}

/**
 * Honor a `?connect=` deeplink by opening the manual connection it names. A shared link (QR
 * code, bookmark, chat message) can point the configurator straight at a network target such
 * as an ELRS Wi-Fi module or a SITL endpoint, so it connects on load without the address being
 * typed. Only ws://, wss:// and tcp:// targets are accepted (see isDeeplinkTarget) — a
 * serial path in a link means nothing on someone else's machine.
 *
 * The parameter is stripped from the URL first: a refresh must not reconnect on its own (the FC
 * side may not be listening again), and the address should not linger in the bar to be re-shared
 * by accident. The target becomes a manual address (parseAddress applies the deeplink rules) and
 * is selected exactly as ConnectButton's own manual path does, so it persists as portOverride and
 * the connect UI labels it correctly.
 */
function connectFromDeeplink() {
    const address = parseAddress(parseConnectDeeplink(window.location.search) ?? "", "deeplink");

    if (!address) {
        return;
    }

    try {
        const url = new URL(window.location.href);
        url.searchParams.delete("connect");
        window.history.replaceState(null, "", url);
    } catch (error) {
        console.warn(`${logHead} Could not strip connect deeplink from URL:`, error);
    }

    console.log(`${logHead} Connecting from deeplink: ${address.target}`);

    useDevicesStore().setPortOverride(address.target);
    useDevicesStore().select({ type: "manual" });

    connectDisconnect();
}

export function initializeConnectionSession() {
    const connectionStore = useConnectionStore();

    EventBus.$on("device-handler:auto-select-serial-device", function () {
        if (
            // Any lease blocks it: an operation (a flash, a board probe) owns the link, or the
            // session holds it. During its own reboot the session's reconnect loop reconnects.
            !getConnectionManager().held.value &&
            !connectionStore.connectedTo &&
            !connectionStore.connectingTo &&
            // The listener must also stay off the CLI tab: a live CLI session is not an MSP
            // connection and taking the port would end it. The reconnect cycle has its own,
            // wider rule — it runs when a reboot has already ended that session.
            !["cli", "firmware_flasher"].includes(useNavigationStore().activeTab ?? "") &&
            useDevicesStore().autoConnect &&
            !isCliOnlyMode()
        ) {
            // selectActivePort points the selection at the device that sent this event.
            // Connect to it. Automatic: the next event retries a failure here.
            connectDisconnect({ automatic: true });
        }
    });

    // Serial and Bluetooth share these handlers: WebBluetooth turns gattserverdisconnected into the
    // same disconnect / removedDevice events, so save-and-reboot and removal need nothing BLE-specific.

    serial.addEventListener("removedDevice", (event: Event) => {
        const { detail } = event as CustomEvent<{ path?: string; protocolType?: string } | undefined>;
        // A DFU device is never the session's device. The path match has no type, and a manual
        // target is free text, so check the tag.
        if (detail?.protocolType === "usb") {
            return;
        }
        // event.detail.path is now a stable per-device id (WebSerial: "serial_N"),
        // so this match is device-specific: removing device A no longer triggers a
        // disconnect when device B is the connected one. A manual target that is a serial
        // path (/dev/rfcomm0) matches its own removal too.
        if (addressMatchesPath(connectionStore.connectedTo, detail?.path)) {
            connectDisconnect();
        }
    });

    Discovery.initialize();
    PortUsage.initialize();

    // On page unload (refresh / tab close) close the serial port so the FC
    // gets a clean disconnect and reconnection works without a physical replug.
    // Unconditional shutdown — ungated by isConnected/connectLock. A page
    // unload mid-reconnect (loop still running) or while the flasher holds the
    // lock must still cancel the loop, stop timers and force-close the transport,
    // otherwise the FC is left holding a half-open port until a physical replug.
    window.addEventListener("pagehide", () => {
        console.log(`${logHead} Page unloading — shutting down connection state and force-closing transport`);
        getConnectionState().shutdown();
        endRebootCycle();
        closeRebootDialog();
        getConnectionManager().forceClose();
    });

    // After the transports are wired up: a manual/network target needs no device enumeration,
    // so a shared connect link can open right away.
    connectFromDeeplink();
}

/**
 * The flasher talks to the board itself (DFU or raw serial), so nothing may take the port
 * while it is open. The CLI tab is deliberately NOT here: the reconnect cycle only runs
 * because a reboot ended the CLI session, and refusing to reconnect there would strand the
 * user on a dead CLI tab.
 * @returns {boolean} true while the flasher is active
 */
function flasherOwnsPort() {
    return useNavigationStore().activeTab === "firmware_flasher";
}

/**
 * May the reconnect cycle connect right now? Read on every tick: Auto-Connect can be switched
 * off mid-window, and the user can walk into the flasher while the FC is still rebooting.
 * @returns {boolean}
 */
function rebootReconnectAllowed() {
    return useDevicesStore().autoConnect && !flasherOwnsPort();
}

/**
 * The reboot loop retries the connect now: a cycle runs, Auto-Connect is on and the flasher tab
 * does not own the port.
 */
function rebootLoopRuns(): boolean {
    return Boolean(currentCycle?.running) && rebootReconnectAllowed();
}

// Dismiss the reboot progress modal. Called when a user disconnect cancels the reboot — the
// dialog closes itself on a concluded window, but a cancel must not wait for its linger.
function closeRebootDialog() {
    const dialogStore = useDialogStore();
    if (dialogStore.activeDialog?.type === "RebootDialog") {
        dialogStore.close();
    }
}

function prepareDisconnect() {
    // Mark this as an intentional disconnect so the later protocol "disconnect" event
    // (handled by onClosed) does not run the unexpected-disconnect teardown on top of
    // finishClose(). Covers both the Disconnect button and the removedDevice route.
    getConnectionState().markIntentionalDisconnect();
    // The reboot cycle is not ended here: the flush of the cycle also uses this function.
    killAllTimeouts();
    killAllIntervals();
    tabSwitchCleanup(() => (useNavigationStore().tabSwitchInProgress = false));
}

function beginDisconnect() {
    console.log(`${logHead} Intentional disconnect (user action / removed device / failed handshake)`);
    prepareDisconnect();
    // A user disconnect ends a reboot window, and no reconnect starts.
    abandonReboot();

    // The FC keeps arming disabled until it gets the release, so send it. A request that gets no
    // reply or is cancelled gives no callback, so the close also starts after the retry time.
    const closeTimer = setTimeout(() => {
        MSP.callbacks_cleanup(); // a late reply must not start a second close
        finishClose();
    }, MSP.TIMEOUT * MSP.MAX_RETRIES);
    mspHelper.enableArming(() => {
        clearTimeout(closeTimer);
        finishClose();
    });
}

// Disconnect when the FC is rebooting: identical to beginDisconnect but WITHOUT the
// enableArming MSP round-trip, which would hang waiting for a response the rebooting
// FC cannot send. Tears the (now-stale) connection down directly.
function disconnectForReboot() {
    console.log(`${logHead} Dropping stale link for reboot (flush timeout)`);
    prepareDisconnect();
    finishClose();
}

// App-level connection teardown WITHOUT dropping the transport: everything onClosed's
// paths do (listeners, flags, live-data timer, UI back to landing) except the
// close of the link (closeSessionLink). The GATT session stays open underneath.
function resetAppConnectionState() {
    resetConnection();
    teardownSessionUi();
    getConnectionState().setLinkOpen(false);
}

// Close a BLE link kept through the reboot when the window ends without a handshake on it. A
// connected link, or a link in its handshake, stays.
function releaseKeptRebootLink() {
    const connectionStore = useConnectionStore();
    if (!rebootLinkKept) {
        return;
    }
    rebootLinkKept = false;
    // Skip while a connect attempt is in flight (connecting_to set, linkOpen not yet):
    // disconnecting under a live WebBluetooth.connect() would tear the device out from
    // under the coroutine. The attempt's own watchdog chain finishes the cleanup —
    // its handshake either completes or fails into the normal teardown.
    if (serial.connected && !isConnected() && !connectionStore.connectingTo) {
        // Already app-level disconnected — skip the redundant unexpected-disconnect teardown.
        getConnectionState().markIntentionalDisconnect();
        closeSessionLink();
    }
}

/** Ends a reboot window without a reconnect: a user action or a dead link replaces the reboot. */
function abandonReboot() {
    endRebootCycle();
    releaseKeptRebootLink();
    closeRebootDialog();
    getConnectionState().concludeReboot(false);
    dropTabAfterReconnect();
}

// BLE variant of disconnectForReboot: keep the GATT session OPEN through the reboot, reset
// only app-level state, and let the retry loop ride the existing session. Dropping and
// re-establishing the link is the fragile part — on Linux/BlueZ a rapid disconnect/connect
// cycle yields a "deaf" session (opens and enumerates, but no notifications arrive).
function softResetForReboot() {
    console.log(`${logHead} Keeping BLE link through reboot — app-level reset only (flush timeout)`);
    prepareDisconnect();
    resetAppConnectionState();
    // prepareDisconnect() armed intentionalDisconnect to suppress teardown for a close it
    // triggers — but this path keeps the link and triggers no close, so nothing consumes the
    // flag. Clear it, or a later genuine drop's onClosed reads it stale and skips
    // finishUnexpectedDisconnect().
    getConnectionState().clearIntentionalDisconnect();
    rebootLinkKept = true;
}

// Explicit disconnect entry point. Safer than `connectDisconnect()` for
// callers that know they want to disconnect, because it does not flip back to
// "connect" if `isConnected` has already been toggled off (e.g. when the UI
// state still shows "connected" but the internal flag just changed).
export function disconnect() {
    const connectionStore = useConnectionStore();
    if (connectionStore.connectLock || !isConnected()) {
        return;
    }
    beginDisconnect();
}

/**
 * The connection store's connectingTo is set while an attempt is in flight. A second open() on the same SerialPort
 * gives an InvalidStateError, and its failure dialog hides that the first attempt was good. The
 * reboot loop and the auto-select listener each make this test before they call
 * connectDisconnect(). Make it here, for all callers. Nothing selected, or a DFU device (which is
 * flashed, not connected), cannot start one.
 * @param address - the resolved selection
 * @returns true when a connect attempt can start now
 */
function canStartConnectionAction(address: ResolvedAddress | null): address is ConnectableAddress {
    const connectionStore = useConnectionStore();
    return !connectionStore.connectLock && !connectionStore.connectingTo && isConnectable(address);
}

/**
 * @param address - the resolved selection, with the manual target and virtual version taken now
 * @param automatic - the app started this attempt, not the user
 */
function beginConnect(address: ConnectableAddress, automatic: boolean) {
    const connectionStore = useConnectionStore();
    // The user connects to another device while a reboot waits for its own device: the user
    // ends the reboot, as a user disconnect does. Else the reboot cycle acts on the new link (at
    // the flush it drops or resets the link that it takes for the rebooted one), and the new
    // connect inherits the reboot phase and the tab that a save was going to open. A BLE link kept
    // through the reboot is closed here: serial.connect changes the transport without closing the
    // old one. Its close mark is consumed below.
    const state = getConnectionState();
    if (!automatic && state.isRebootWindowOpen && !sameAddress(address, state.rebootTarget?.address ?? null)) {
        abandonReboot();
    }

    // Finish the teardown of the old link first, as if its close had already ended. The mark
    // means that we started a close and its "disconnect" event did not reach onClosed yet:
    // - the close is still running, and serial.connect drops its event (the close is replaced);
    // - the transport returned early and sends no event (e.g. WebBluetooth when closeRequested
    //   is already set).
    // onClosed consumes the mark. Do this before the new attempt sets connectingTo or adds its
    // listeners, so that onClosed does not see the new attempt.
    if (getConnectionState().intentionalDisconnect) {
        onClosed(true);
    }

    const lease = holdSessionLease();
    if (!lease) {
        console.log(`${logHead} Connect refused: "${getConnectionManager().operation?.owner}" holds the link`);
        return;
    }

    console.log(`${logHead} Connecting to: ${describeAddress(address)}`);
    // The address as connected: a later edit of the manual target or virtual version does not
    // change what the connection is labelled as or compared against.
    connectionStore.connectingTo = address;

    // lock the device picker while we are connecting / connected
    useDevicesStore().setPickerDisabled(true);

    // Safety net for the pre-open phase: some protocols (e.g. a ws:// endpoint that errors
    // before onopen) never emit a "connect" event, so onOpen never runs to clear connecting_to
    // and the Connect button would spin forever. If the attempt neither opens nor becomes valid
    // within the window, recover the UI and tell the user. The disconnect-during-connect path in
    // onClosed normally handles this sooner; this covers protocols that signal nothing at all.
    // Manual/TCP targets (e.g. an ELRS Wi-Fi module) have a longer handshake over a slow AP, so
    // give them a wider window than the enumerated-serial default before the safety net calls
    // the attempt failed.
    const connectAttemptTimeout = address.type === "manual" ? 20000 : 10000;
    addTimeout(
        "connectAttempt",
        function () {
            if (connectionStore.connectingTo && !connectionStore.connectionValid) {
                abortConnection("connectionFailed");
            }
        },
        connectAttemptTimeout,
    );

    // Set up event listeners for non-virtual connections
    const virtual = address.type === "virtual";
    if (!virtual) {
        serial.removeEventListener("connect", connectHandler);
        serial.addEventListener("connect", connectHandler);

        serial.removeEventListener("disconnect", disconnectHandler);
        serial.addEventListener("disconnect", disconnectHandler);

        getConnectionState().attemptStarted(automatic);
    }

    void lease.connect(address, { baudRate: DEFAULT_BAUDS }, virtual ? openVirtual : undefined);
    console.log("Press Ctrl+I to open CLI panel");
}

/**
 * Toggle the connection.
 * @param {{automatic?: boolean}} [options] - automatic: the app started this, not the user
 */
export function connectDisconnect({ automatic = false } = {}) {
    const connectionStore = useConnectionStore();
    // connectLock also covers a flash: the flash holds an operation lease to its end.
    if (connectionStore.connectLock) {
        return;
    }

    if (isConnected()) {
        beginDisconnect();
    } else {
        const address = useDevicesStore().resolvedSelection();
        if (!canStartConnectionAction(address)) {
            return;
        }
        beginConnect(address, automatic);
    }

    registerCliHotkey();
}

/** Closes the link and tears down the UI of the connection. */
function finishClose() {
    const connectionStore = useConnectionStore();
    const wasConnected = connectionStore.connectionValid;

    closeSessionLink();

    if (connectionStore.virtualMode) {
        onClosed(true);
    }

    // unlock the device picker
    useDevicesStore().setPickerDisabled(false);

    if (wasConnected) {
        // Close a modal of the session (for example the version-mismatch notice), so that a
        // disconnect does not leave it open.
        const dialogStore = useDialogStore();
        const activeType = dialogStore.activeDialog?.type;
        if (activeType === "InteractiveDialog" || activeType === "InformationDialog") {
            dialogStore.close();
        }
    }

    teardownSessionUi();

    getConnectionState().setLinkOpen(false);
    endSessionIfOver();
}

// Complete the teardown for an UNEXPECTED disconnect (cable unplug / FC reboot / BLE drop).
// finishClose() is never reached on this path because the protocol only emits a "disconnect"
// event (no "removedDevice") for BLE/Capacitor/WebSocket/TCP. Deliberately does NOT re-enable
// arming — the link is already gone, so that MSP callback would never fire.
function finishUnexpectedDisconnect() {
    // Clear this connection's handshake watchdogs. addTimeout does NOT de-duplicate
    // names, so a stale timer left armed here would fire into a healthy successor connection.
    removeTimeout("connecting");
    removeTimeout("connectAttempt");

    // Before the UI teardown, so a late removedDevice cannot re-enter connectDisconnect()
    // against a still-"connected" state.
    getConnectionState().setLinkOpen(false);

    // Close a modal of the lost link. The reboot dialog stays: it closes itself when the window ends.
    const dialogStore = useDialogStore();
    if (dialogStore.activeDialog?.type !== "RebootDialog") {
        dialogStore.close();
    }

    teardownSessionUi();
}

function setConnectionTimeout() {
    const connectionStore = useConnectionStore();
    // During the reboot loop, a link that does not answer belongs to a still-booting FC. A short
    // timeout drops it, so that the loop can try again in the window.
    addTimeout(
        "connecting",
        function () {
            if (connectionStore.connectionValid) {
                return;
            }

            // Read again: the loop can stop during the wait. Then the normal failure path runs.
            if (rebootLoopRuns()) {
                // Bytes in the last stall slice: the FC answers slowly (BLE chunks MSP). Wait one more slice.
                const lastReceived = MSP.last_received_timestamp;
                if (lastReceived !== null && Date.now() - lastReceived < REBOOT_HANDSHAKE_STALL_MS) {
                    setConnectionTimeout();
                    return;
                }
                console.log(`${logHead} Handshake stalled during reboot reconnect, dropping link to retry`);
                abortConnection("noConfigurationReceived");
                return;
            }

            gui_log(i18n.getMessage("noConfigurationReceived"));

            // Bounded HANDSHAKING timeout — the FC opened the link but
            // never completed the MSP chain. HANDSHAKING -> FAILED; the
            // disconnect below tears it down (-> onClosed -> notifyClosed -> IDLE).
            getConnectionState().setPhase(ConnPhase.FAILED);
            connectDisconnect();
        },
        rebootLoopRuns() ? REBOOT_HANDSHAKE_STALL_MS : 10000,
    );
}

function resetConnection() {
    // Remove them whatever the selection is now: after an unplug the selection can fall back to
    // virtual before this runs. A virtual connect does not add them.
    serial.removeEventListener("connect", connectHandler);
    serial.removeEventListener("disconnect", disconnectHandler);

    resetApplication();

    // unlock the device picker
    useDevicesStore().setPickerDisabled(false);
}

/**
 * @param messageKey - the failure message; by default it tells how far the attempt got
 * @param report - show the failure dialog when the failure is user-facing
 */
function abortConnection(messageKey?: string, report = true) {
    removeTimeout("connecting"); // kill post-open connecting timer
    removeTimeout("connectAttempt"); // kill pre-open watchdog

    const state = getConnectionState();
    // Read before the phase changes below, which ends the attempt it describes.
    const reportFailure = state.failureIsUserFacing;
    // The reboot loop tries again on its next tick, and the end of the window reports a failure.
    const rebootRetry = rebootLoopRuns();

    // Default message reflects how far the attempt got: a port that already opened but failed
    // the handshake (e.g. invalid API version) did not "fail to open". A manual/TCP/WebSocket
    // target (e.g. an ELRS Wi-Fi bridge) never opens a "serial port" either, so report a
    // network-appropriate failure rather than the misleading serial one.
    const connectionStore = useConnectionStore();
    const isManualTarget =
        connectionStore.connectingTo?.type === "manual" || isNetworkAddress(connectionStore.connectingTo);
    const effectiveKey =
        messageKey ?? (connectionStore.connectedTo || isManualTarget ? "connectionFailed" : "serialPortOpenFail");
    const message = i18n.getMessage(effectiveKey);

    // A retry keeps the reconnect phase: with FAILED, selectActivePort() moves the selection off
    // the rebooting device. FAILED stays until the next attempt.
    if (rebootRetry) {
        state.reconnectStarted();
    } else {
        state.setPhase(ConnPhase.FAILED);
    }

    connectionStore.connectedTo = null;
    connectionStore.connectingTo = null;

    // The log panel keeps every failure; only the dialog is withheld.
    gui_log(message);
    if (report && reportFailure && !rebootRetry) {
        showConnectionFailedDialog(message);
    }

    resetConnection();
    // The transport can still wait for an earlier close before it opens. Cancel that open:
    // otherwise the port opens later with nobody listening, and stays held.
    sessionLease?.cancelPendingOpen();

    // A handshake that fails after the open leaves the link open: close it. resetConnection removed
    // the disconnect listener, so onClosed does not run. A BLE link kept through the reboot stays
    // open for the next retry: a new session can be deaf (Linux/BlueZ).
    if (state.linkOpen) {
        state.setLinkOpen(false);
        if (!(rebootRetry && rebootLinkKept && serial.connected)) {
            rebootLinkKept = false;
            closeSessionLink();
        }
    }
    endSessionIfOver();
}

// Surface a connection failure to the user with a dismissible dialog, not just a log line
// that is easy to miss. `text` may contain HTML markup (InformationDialog renders it).
function showConnectionFailedDialog(text: string, title = i18n.getMessage("connectionFailedTitle")) {
    const dialogStore = useDialogStore();
    dialogStore.open(
        "InformationDialog",
        {
            title,
            text,
            confirmText: i18n.getMessage("close"),
        },
        {
            confirm: () => dialogStore.close(),
        },
    );
}

function onClosed(result: unknown) {
    const connectionStore = useConnectionStore();
    // A "disconnect" that arrives while we are still in the connect phase (onOpen never ran, so
    // the link never became valid) is a *failed connection attempt*, not the loss of an
    // established link — e.g. a ws:// endpoint refused before onopen, which dispatches only
    // "disconnect" and never "connect". Recover the Connect button and tell the user instead of
    // running the established-connection teardown.
    if (
        connectionStore.connectingTo &&
        !connectionStore.connectionValid &&
        !getConnectionState().intentionalDisconnect
    ) {
        abortConnection("connectionFailed");
        return;
    }

    gui_log(i18n.getMessage(result ? "serialPortClosedOk" : "serialPortClosedFail"));

    clearConnectionTimestamp();

    console.log(`${logHead} Connection closed:`, result);

    // A real transport close ends any kept-BLE-link session: after this, a stalled
    // handshake means a re-established (possibly deaf) session, not the pre-reboot one.
    rebootLinkKept = false;

    resetConnection();

    // onClosed runs for BOTH disconnect paths: intentional (finishClose → closeSessionLink()
    // → protocol "disconnect" event, which fires on a later microtask) and unexpected (unplug /
    // FC reboot / BLE drop). Read-and-reset the guard here — it cannot be cleared in finishClose(),
    // which returns before this microtask runs. Intentional disconnects are already fully torn
    // down by finishClose(); for unexpected ones complete the same UI teardown now.
    const wasIntentional = getConnectionState().consumeIntentionalDisconnect();
    if (!wasIntentional) {
        finishUnexpectedDisconnect();
    }

    // Single teardown convergence point — settle the connection state to IDLE for both
    // intentional and unexpected closes. A reboot's link drop is left alone
    // (notifyClosed ignores REBOOTING/RECONNECTING); its conclude settles it.
    getConnectionState().notifyClosed();
    endSessionIfOver();
}

/**
 * Idle window, in milliseconds, of complete FC silence before the link is treated as dead.
 *
 * A single MSP request exhausting its retries spans only `MSP.MAX_RETRIES × MSP.TIMEOUT`
 * (~3 s) of silence — a threshold a high-latency transport (WiFi/TCP bridge, BLE) can cross
 * on a transient spike while the link is otherwise healthy. This window is set above one
 * request's retry span so a lone slow request never triggers teardown, yet short enough that
 * a genuinely hung FC is dropped promptly.
 *
 * @constant {number}
 */
const DEAD_LINK_TIMEOUT = 5000;

/**
 * `MSP.onTimeout` hook — runs when an errorAware request exhausts `MSP.MAX_RETRIES`.
 *
 * A single exhausted request does not imply the FC is gone, so teardown is gated on the link's
 * measured liveness rather than one request's failure. `MSP.last_received_timestamp` advances on
 * every inbound byte, so any traffic within {@link DEAD_LINK_TIMEOUT} means the FC is responsive
 * but slow — the link is kept open for the poller to retry. Only uninterrupted silence for the
 * full window is classified as a dead link.
 *
 * A hung FC keeps the transport physically open, so no `disconnect` event fires on its own. When
 * the link is dead this mirrors the reboot teardown path: it flags the disconnect as intentional
 * (so {@link onClosed} skips unexpected-disconnect handling) and closes without the
 * `enableArming` round-trip, which would itself hang against the dead FC. Re-entrancy is
 * bounded by the `isConnected()` guard — teardown clears `MSP.onTimeout` and the connection-valid
 * flag before a subsequent timeout can re-enter.
 *
 * @returns {void}
 */
function handleConnectionTimeout() {
    if (!isConnected()) {
        return;
    }

    const lastReceived = MSP.last_received_timestamp;
    if (lastReceived !== null && Date.now() - lastReceived < DEAD_LINK_TIMEOUT) {
        // Inbound traffic within the window: the FC is responding, just slowly — keep the link.
        return;
    }

    prepareDisconnect();
    abandonReboot();
    finishClose();
    showConnectionFailedDialog(i18n.getMessage("connectionLostUnresponsive"), i18n.getMessage("connectionLostTitle"));
}

export function reinitializeConnection() {
    const connectionStore = useConnectionStore();
    // Virtual has no FC to reboot: toggle the fake link, and toggle it back with Auto-Connect
    // on. No reboot window — nothing is going away that we have to wait for, and the phase
    // follows the toggle instead of being declared CONNECTED before the reconnect runs.
    if (connectionStore.virtualMode) {
        connectDisconnect();
        if (useDevicesStore().autoConnect) {
            setTimeout(() => connectDisconnect({ automatic: true }), 500);
        }
        return;
    }

    // Open the reboot window in the connection state: the single owner of the reboot
    // lifecycle's start time, duration, phase — and which device it is waiting for, captured
    // now while that device is still listed.
    openRebootWindow();

    // openRebootWindow() above sets the connection state to REBOOTING. selectActivePort() then
    // reports isReconnecting and keeps the current selection. It does not change the selection
    // to the expert-mode virtual or manual device while the FC is off the port list, and it
    // re-points the selection when the device returns under a new id.

    // Send reboot command to the flight controller
    MSP.send_message(MSPCodes.MSP_REBOOT, false, false);

    // A BLE/manual link survives the reboot command (only the MCU restarts), so
    // connectionValid stays stale-true until the flush drops it ~1.5s later. Force it
    // false now so the reboot dialog and retry loop wait for a real reconnect.
    connectionStore.connectionValid = false;

    // One reconnect cycle for every hardware target owns the window, serial included.
    const activeTab = useNavigationStore().activeTab;
    if (activeTab === "cli" || activeTab === "presets") {
        console.log(`${logHead} Rebooting in ${activeTab} tab, skipping reboot dialog`);
        gui_log(i18n.getMessage("deviceRebooting"));
    } else {
        showRebootDialog();
    }

    newRebootCycle().start();
}

/**
 * Open the reboot window before a CLI command that reboots the FC (`save`, `exit`), while the link
 * is open, so the reboot target is recorded. Without it, the close moves the selection to a
 * fallback device and the reconnect goes there.
 * @returns the cycle of this reboot: call schedule() after the command, or cancel() when the FC
 * refused it
 */
export function prepareRebootReconnect(): RebootCycle {
    openRebootWindow();
    return newRebootCycle();
}

// A reboot window that ends without a reconnect (timed out, Auto-Connect off, board unplugged)
// drops the tab a save-and-reboot was heading for, so a later, unrelated connect opens the
// remembered tab or Setup instead of jumping to it.
function dropTabAfterReconnect() {
    useNavigationStore().tabAfterReconnect = null;
}

/** Stops the current reboot cycle and makes a new one the owner of the reboot window. */
function newRebootCycle(): RebootCycle {
    endRebootCycle();
    currentCycle = new RebootCycle();
    return currentCycle;
}

/** Stops the current reboot cycle. */
function endRebootCycle() {
    currentCycle?.stop();
    currentCycle = null;
}

/**
 * The reconnect cycle of one reboot. The link bounces or survives as the FC restarts, and no
 * single event tells that the FC is ready. The cycle waits for the reboot command to flush,
 * drops or keeps the stale link, then retries until the FC answers or the window ends.
 */
class RebootCycle {
    private timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | undefined;

    /** The flush timer or the retry loop runs. */
    get running(): boolean {
        return this.timer !== undefined;
    }

    /**
     * Starts the reconnect after a CLI command that reboots the FC. BLE and manual links do not
     * re-enumerate, so nothing else starts it. Does nothing when a newer reboot or a user
     * disconnect replaced this cycle during the command.
     */
    schedule(): void {
        if (currentCycle !== this) {
            console.log(`${logHead} Reboot window closed during the command, no reconnect`);
            return;
        }
        // Open the window again with the recorded target, to start its clock now.
        const target = getConnectionState().rebootTarget;
        openRebootWindow(target ?? undefined);
        // A link that survives the reboot stays valid until the flush drops it. Set it false now, as
        // Save & Reboot does. A native USB link of a save that did not reboot the FC stays valid.
        if (isDrivenRebootTarget(target) || linkSurvivesReboot(target)) {
            useConnectionStore().connectionValid = false;
        }
        this.start();
    }

    /** Closes the window when the FC refused the command (`###ERROR`). The link stays open. */
    cancel(): void {
        if (currentCycle === this) {
            this.end(false);
        }
    }

    start(): void {
        this.timer = setTimeout(() => this.flush(), REBOOT_FLUSH_DELAY_MS);
    }

    stop(): void {
        clearTimeout(this.timer);
        clearInterval(this.timer);
        this.timer = undefined;
    }

    private flush() {
        // The target recorded when the reboot started: the selection can have changed since.
        const rebootTarget = getConnectionState().rebootTarget;
        const driven = isDrivenRebootTarget(rebootTarget);

        // A driven link, or a link behind a USB-UART bridge, survives the reboot and gets no
        // disconnect event: drop it. A BLE link that auto-reconnects is kept (softResetForReboot),
        // because a new GATT session can be deaf on Linux/BlueZ. An open native serial link means
        // that the FC did not reboot: leave it to the transport.
        if ((driven || linkSurvivesReboot(rebootTarget)) && isConnected()) {
            const keepBleLink = rebootTarget?.address?.type === "bluetooth" && useDevicesStore().autoConnect;
            if (keepBleLink) {
                softResetForReboot();
            } else {
                disconnectForReboot();
            }
        }

        // Without retries, a driven target has nothing left to wait for. Serial waits for its port.
        if (driven && !rebootReconnectAllowed()) {
            this.end(false);
            return;
        }

        // REBOOTING -> RECONNECTING. A handshake that the user started before the flush keeps
        // HANDSHAKING, unless the flush dropped its link.
        if (getConnectionState().state !== ConnPhase.HANDSHAKING || !isConnected()) {
            getConnectionState().reconnectStarted();
        }

        this.timer = setInterval(() => this.tick(driven), REBOOT_RECONNECT_RETRY_MS);
    }

    private tick(driven: boolean) {
        const connectionStore = useConnectionStore();
        const state = getConnectionState();
        // Read live: the user can switch Auto-Connect off or open the flasher tab in the window.
        const mayConnect = rebootReconnectAllowed();
        // Without retries, the wait ends when nothing is left to wait for: at once for a driven
        // target or the flasher tab, else when THIS device is listed again.
        const waitedOut = !mayConnect && (driven || flasherOwnsPort() || rebootDeviceBack(state.rebootTarget));
        if (connectionStore.connectionValid || state.rebootWindowExpired || waitedOut) {
            this.end(mayConnect);
            return;
        }
        if (mayConnect && !isConnected() && !connectionStore.connectingTo) {
            // A drop between attempts is not heard (resetConnection removed the listener). Read the
            // kept-link flag again from the transport.
            if (rebootLinkKept && !serial.connected) {
                rebootLinkKept = false;
            }
            // Drop the queued resends of the reboot command before the new handshake.
            MSP.disconnect_cleanup();
            // The selection still points at the rebooting device (isReconnecting). A failed
            // attempt is retried on the next tick.
            connectDisconnect({ automatic: true });
        }
    }

    /**
     * Stops the cycle and closes the reboot window: reconnected, timed out, or nothing left to
     * wait for. An attempt of the cycle that still runs is ended.
     * @param retried - the loop retried the connect (Auto-Connect on, no flasher tab)
     */
    private end(retried: boolean) {
        const valid = useConnectionStore().connectionValid;
        const endAttempt = !valid && this.attemptRuns();
        endRebootCycle();
        // The window is over: end the attempt of the cycle. The window reports the failure once.
        if (endAttempt) {
            abortConnection(undefined, false);
        }
        getConnectionState().concludeReboot(valid);
        if (!valid) {
            dropTabAfterReconnect();
            reportRebootFailure(retried);
        }
        releaseKeptRebootLink();
        endSessionIfOver();
    }

    /**
     * An attempt of this cycle is opening or in its handshake. During the window, only the cycle
     * starts an automatic attempt: the session lease stops the auto-select listener. A connect
     * that the user started is not of the cycle.
     */
    private attemptRuns(): boolean {
        const state = getConnectionState();
        const inFlight =
            Boolean(useConnectionStore().connectingTo) || (state.linkOpen && state.state === ConnPhase.HANDSHAKING);
        return inFlight && state.automaticAttempt;
    }
}

/**
 * Is the rebooting device on the device list again?
 * @param target - the target that the reboot window recorded
 */
function rebootDeviceBack(target: RebootTarget | null): boolean {
    return target?.device
        ? Boolean(Discovery.findDescribedDevice(target.device))
        : Discovery.isListedDevice(useDevicesStore().selected);
}

/**
 * Reports a reboot window that ends without a reconnect. The loop kept the failures of its retries
 * quiet. The CLI and Presets tabs show no reboot dialog. The notice replaces a prompt of an
 * attempt that the end of the window ended.
 * @param retried - the loop retried the connect (Auto-Connect on, no flasher tab)
 */
function reportRebootFailure(retried: boolean) {
    if (!retried) {
        return;
    }
    const message = i18n.getMessage("rebootFlightControllerFailed");
    gui_log(message);
    // The reboot dialog shows the result itself.
    if (useDialogStore().activeDialog?.type !== "RebootDialog") {
        showConnectionFailedDialog(message);
    }
}

function showRebootDialog() {
    gui_log(i18n.getMessage("deviceRebooting"));

    // The dialog is a view of the reboot window: it renders progress from the window the
    // reconnect cycle opened, reports what that cycle concluded, and closes itself. It does
    // not decide when the reboot is over — that owner is the reboot cycle.
    useDialogStore().open("RebootDialog");
}
