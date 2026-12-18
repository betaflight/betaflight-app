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
 * connection_state.ts — connection-status holder.
 *
 * Tracks the current lifecycle PHASE plus the operational flags the session reads (linkOpen,
 * intentionalDisconnect, the attempt's origin). Read by the serial and reboot paths —
 * connection_session, serial_backend, discovery. FLASHING is not stored: the state shows it
 * while the flash lease of the connection manager is held. The UI reads the connection store's
 * connectionValid, not this. State lives in Vue `ref`s, so a `computed` over a getter would track
 * it if a consumer ever needs that. Leaf module: at runtime it imports only `vue` (no Pinia, no
 * serial_backend or connection_session; the discovery import is type-only), so the
 * serial/port layer can import it without a cycle or an active-pinia requirement. The app instance
 * is in the Pinia store src/stores/connectionInstances.ts (getConnectionState()).
 *
 * There is no transition table and no reconnect token. A reconnect uses the port from the last
 * selection. selectActivePort() reads isReconnecting and keeps that selection. It does not
 * change the selection to the expert-mode virtual or manual device during a reboot.
 * If the device comes back with a new id, the addedDevice event selects it again. The retry
 * loop then uses the new selection.
 */
import { ref } from "vue";
import type { ConnectionManager } from "./connection_manager";
import type { DeviceDescriptor } from "./discovery";
import type { ResolvedAddress } from "./device_address";

/** Lifecycle phases (read-model values). */
export const State = Object.freeze({
    IDLE: "IDLE",
    CONNECTING: "CONNECTING",
    HANDSHAKING: "HANDSHAKING",
    CONNECTED: "CONNECTED",
    CLI: "CLI", // ready, reduced-capability (CLI-only) session
    REBOOTING: "REBOOTING",
    RECONNECTING: "RECONNECTING",
    FLASHING: "FLASHING",
    FAILED: "FAILED",
} as const);

export type Phase = (typeof State)[keyof typeof State];

/**
 * The device that a reboot waits for, recorded when the reboot starts. The reboot rules read this
 * record and not the live selection: the selection can change, and the device can leave the list,
 * before the rules run.
 */
export interface RebootTarget {
    /** The address of the link that reboots: its type tells how the link behaves across the reboot. */
    address: ResolvedAddress | null;
    /**
     * The USB ids find a device that comes back on a new path. Null when the address is not a listed
     * serial or Bluetooth device (for example a manual, network or virtual link).
     */
    device: DeviceDescriptor | null;
}

/** The open reboot reconnect window; see ConnectionState.requestReboot. */
interface RebootWindow {
    startedAt: number;
    durationMs: number;
    target: RebootTarget | null;
    /** Identifies this window; see ConnectionState.rebootWindowId. */
    id: number;
}

/**
 * Phases during which a connect/reconnect attempt is in flight. selectActivePort()
 * suppresses the expert-mode virtual/manual fallback throughout this whole window —
 * CONNECTING/HANDSHAKING are included because a reboot reconnect passes through them
 * on each retry, and dropping the guard there would let a transient device-list
 * refresh hijack the selection mid-handshake.
 */
const RECONNECTING_STATES: ReadonlySet<Phase> = Object.freeze(
    new Set<Phase>([State.CONNECTING, State.HANDSHAKING, State.REBOOTING, State.RECONNECTING]),
);

/**
 * Phases a reboot genuinely owns: the link drop during these is expected and their
 * own conclude settles them, so notifyClosed() must leave them alone. A close during
 * any other in-flight phase (CONNECTING/HANDSHAKING) is an unexpected drop and settles
 * to IDLE.
 */
const REBOOT_OWNED_STATES: ReadonlySet<Phase> = Object.freeze(new Set<Phase>([State.REBOOTING, State.RECONNECTING]));

/** The reboot owns this phase. */
function rebootOwns(phase: Phase): boolean {
    return REBOOT_OWNED_STATES.has(phase);
}

export class ConnectionState {
    /** The manager whose session lease ends when the session is over, and whose flash lease shows FLASHING. */
    constructor(private readonly manager: Pick<ConnectionManager, "endSession" | "operation">) {}

    private readonly _state = ref<Phase>(State.IDLE);
    // The next close is user-initiated (so the disconnect handler doesn't run
    // the unexpected-disconnect teardown on top of the intentional one).
    private readonly _intentionalDisconnect = ref(false);
    // A transport link is currently open (was the `isConnected` of serial_backend, now of the session).
    private readonly _linkOpen = ref(false);
    // The reboot reconnect window: { startedAt, durationMs, target } while a reboot is in
    // progress, null otherwise. Single source of truth for how long the reconnect
    // may take — the retry loop and the reboot dialog read the same snapshot, taken
    // once per reboot.
    private readonly _rebootWindow = ref<RebootWindow | null>(null);
    // Counts the reboot windows that requestReboot opened. It identifies the open window, so that a
    // caller can see that the window it opened has closed or was opened again.
    private _rebootWindowCount = 0;
    // The attempt in flight was started by the app, not the user.
    private readonly _automaticAttempt = ref(false);

    /**
     * The phase. FLASHING while a flash lease is held, else the stored phase. The decisions in
     * this class read the stored phase: a flash lease, which has no parent, cannot be held with a
     * session lease, so a flash is never in a reboot window or a handshake.
     */
    get state(): Phase {
        return this.manager.operation?.flash ? State.FLASHING : this._state.value;
    }

    /** A connect/reconnect attempt is in flight — keep the current port selected, no fallback. */
    get isReconnecting(): boolean {
        return RECONNECTING_STATES.has(this._state.value);
    }

    /**
     * A connect attempt begins. A reboot reconnect keeps its own phase.
     * @param automatic - the app started this attempt, not the user
     */
    attemptStarted(automatic = false): void {
        this._automaticAttempt.value = automatic;
        if (!rebootOwns(this._state.value)) {
            this.setPhase(State.CONNECTING);
        }
    }

    /**
     * Should a failed attempt reach the user? Yes if they asked for it, or if the link had
     * opened — a handshake rejected after the open is terminal. An app-initiated attempt
     * that never opened is retried by the next device event, so it stays quiet.
     */
    get failureIsUserFacing(): boolean {
        return !this._automaticAttempt.value || this._linkOpen.value;
    }

    /** Set the lifecycle phase. See endSessionIfOver() for the end of the session lease. */
    setPhase(phase: Phase): void {
        this._state.value = phase;
        this.endSessionIfOver();
    }

    /**
     * Ends the session lease when the session is over: the phase has settled to IDLE or FAILED,
     * no reboot window is open, and the link is closed. All three are necessary:
     * - A user disconnect settles the phase before the close completes. The link is still open
     *   then, so the lease stays until the close starts. finishClose clears linkOpen when it starts
     *   the transport close, not when that close completes.
     * - Inside the reboot window, a failed retry and the close after it keep the lease, because
     *   the reboot reconnect runs under it. concludeReboot() removes the window first.
     * - A reboot reconnect that is in its handshake when the window ends keeps the lease. If it
     *   completes, the session continues under the same lease; if it fails, its close ends it.
     */
    private endSessionIfOver(): void {
        const phase = this._state.value;
        if ((phase === State.IDLE || phase === State.FAILED) && !this.isRebootWindowOpen && !this._linkOpen.value) {
            this.manager.endSession();
        }
    }

    // ---- Reboot / reconnect window ----------------------------------------

    /**
     * Begin a reboot: (re)open the reconnect window for `windowMs`. The phase change is
     * a no-op if a reboot/reconnect is already in flight, but the window is always
     * refreshed — a second save inside the window restarts the clock, matching the
     * retry loop's own restart.
     * @param windowMs - how long the reconnect may take
     * @param target - which device is coming back. Held opaquely: this module knows the window,
     *   not devices.
     */
    requestReboot(windowMs = 10000, target: RebootTarget | null = null): void {
        this._rebootWindowCount += 1;
        this._rebootWindow.value = { startedAt: Date.now(), durationMs: windowMs, target, id: this._rebootWindowCount };
        if (this.isReconnecting) {
            return;
        }
        this.setPhase(State.REBOOTING);
    }

    /** A reboot reconnect window is open (from requestReboot until concludeReboot). */
    get isRebootWindowOpen(): boolean {
        return this._rebootWindow.value !== null;
    }

    /** Duration of the open reboot window (0 if none) — snapshotted at requestReboot. */
    get rebootWindowMs(): number {
        return this._rebootWindow.value?.durationMs ?? 0;
    }

    /** The device the open window is waiting for (null if none, or if it was not identified). */
    get rebootTarget(): RebootTarget | null {
        return this._rebootWindow.value?.target ?? null;
    }

    /** Start timestamp of the open reboot window (0 if none). */
    get rebootWindowStartedAt(): number {
        return this._rebootWindow.value?.startedAt ?? 0;
    }

    /**
     * The identifier of the open reboot window (0 if none). Each requestReboot gives a new value, so
     * the value is different after the window closes or opens again.
     */
    get rebootWindowId(): number {
        return this._rebootWindow.value?.id ?? 0;
    }

    /** The open reboot window has run past its duration. False when no window is open. */
    get rebootWindowExpired(): boolean {
        return this.rebootWindowOverrun(0);
    }

    /**
     * The open reboot window has run past its duration plus `graceMs`. False when no window is open.
     * @param graceMs - the time after the deadline that a handshake can use to complete
     */
    rebootWindowOverrun(graceMs: number): boolean {
        const window = this._rebootWindow.value;
        return window !== null && Date.now() - window.startedAt > window.durationMs + graceMs;
    }

    /** Enter the reconnect-wait phase (from a reboot, or a CLI save-and-reconnect). */
    reconnectStarted(): void {
        this.setPhase(State.RECONNECTING);
    }

    /** Settle a reboot/reconnect window: reconnected -> CONNECTED, else -> IDLE. */
    concludeReboot(reconnected: boolean): void {
        this._rebootWindow.value = null;
        this.setPhase(reconnected ? State.CONNECTED : State.IDLE);
    }

    /**
     * Settle on a link close, from the single teardown convergence point (onClosed).
     * A reboot's link drop is expected and still owns the lifecycle, so REBOOTING/
     * RECONNECTING are left untouched (their conclude settles them). Any other in-flight
     * phase — including an unexpected drop mid-CONNECTING/HANDSHAKING — settles to IDLE.
     */
    notifyClosed(): void {
        if (this._state.value === State.IDLE || rebootOwns(this._state.value)) {
            return;
        }
        this.setPhase(State.IDLE);
    }

    // ---- Operational flags -------------------------------------------------

    markIntentionalDisconnect(): void {
        this._intentionalDisconnect.value = true;
    }

    clearIntentionalDisconnect(): void {
        this._intentionalDisconnect.value = false;
    }

    /** Non-destructive peek: is the next close expected to be intentional? */
    get intentionalDisconnect(): boolean {
        return this._intentionalDisconnect.value;
    }

    /** Read-and-reset: was the close that just happened intentional? */
    consumeIntentionalDisconnect(): boolean {
        const wasIntentional = this._intentionalDisconnect.value;
        this._intentionalDisconnect.value = false;
        return wasIntentional;
    }

    get linkOpen(): boolean {
        return this._linkOpen.value;
    }

    setLinkOpen(open: boolean): void {
        this._linkOpen.value = Boolean(open);
        if (!open) {
            this.endSessionIfOver();
        }
    }

    /** Hard shutdown for page unload (pagehide): collapse to IDLE, ungated. */
    shutdown(): void {
        this._linkOpen.value = false;
        this._rebootWindow.value = null;
        this.setPhase(State.IDLE);
    }
}
