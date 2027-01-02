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

import { computed, reactive } from "vue";
import { useFlightControllerStore } from "@/stores/fc";
import { useConnectionStore } from "@/stores/connection";
import { i18n } from "../../js/localization";
import { findCliError, isMspCliSupported, send as cliSend } from "../useMspCliSession";
import { withSaveFailureMessage } from "../useSaving";

/** TX and RX of one UART. `tx` and `rx` are the board default pins. */
export interface PortPins {
    tx: string;
    rx: string;
    /** null: the pins were remapped by hand. */
    swapped: boolean | null;
    wantSwapped: boolean;
}

const READ_TIMEOUT_MS = 10000;
const PIN_LINE = /^(#?)resource (SERIAL|LPUART)_(TX|RX) (\d+) (\S+)$/;

// GD32 is not here: the firmware sets UART_TRAIT_PINSWAP for it, but no GD32 driver writes the swap register.
const SWAP_MCUS = /^(STM32(F7|H7|G4|H5|C5|N6)|AT32F435|X32M7)/;

export function canSwapPins(mcuName: string): boolean {
    return SWAP_MCUS.test(mcuName);
}

/**
 * @param current reply to `resource`, which omits unassigned pins
 * @param diff reply to `diff hardware defaults`, which prints a default only where it differs
 * @returns pins by port CLI name, for ports whose board default has both TX and RX
 */
export function parsePortPins(current: readonly string[], diff: readonly string[]): Record<string, PortPins> {
    const now: Record<string, string> = {};
    const defaults: Record<string, string> = {};
    const ports = new Set<string>();

    const read = (lines: readonly string[], prefix: string, into: Record<string, string>) => {
        for (const line of lines) {
            const match = PIN_LINE.exec(line.trim());
            if (match?.[1] === prefix) {
                const [, , type, direction, index, pin] = match;
                const port = `${type === "SERIAL" ? "UART" : type}${index}`;
                ports.add(port);
                into[`${port} ${direction}`] = pin;
            }
        }
    };
    read(current, "", now);
    read(diff, "#", defaults);

    const result: Record<string, PortPins> = {};
    for (const port of ports) {
        const [nowTx, nowRx] = [now[`${port} TX`] ?? "NONE", now[`${port} RX`] ?? "NONE"];
        const [tx, rx] = [defaults[`${port} TX`] ?? nowTx, defaults[`${port} RX`] ?? nowRx];
        if (tx === "NONE" || rx === "NONE") {
            continue;
        }

        let swapped: boolean | null = null;
        if (nowTx === tx && nowRx === rx) {
            swapped = false;
        } else if (nowTx === rx && nowRx === tx) {
            swapped = true;
        }
        result[port] = { tx, rx, swapped, wantSwapped: swapped ?? false };
    }

    return result;
}

async function readLines(command: string): Promise<string[]> {
    const lines = await cliSend(command, { timeoutMs: READ_TIMEOUT_MS });
    const error = findCliError(lines);
    if (error) {
        throw new Error(error);
    }
    return lines;
}

/**
 * Reads the pins once per connection.
 * A failure only hides the switch: the next load reads again.
 */
export async function loadPortPins(): Promise<void> {
    const fcStore = useFlightControllerStore();
    // A reconnect during the read replaces serialConfig, so the old answer stays on the old object.
    const config = fcStore.serialConfig;
    // The virtual FC has no CLI.
    if (config.pins !== undefined || !isMspCliSupported() || useConnectionStore().virtualMode) {
        return;
    }

    try {
        const current = await readLines("resource");
        const diff = await readLines("diff hardware defaults");
        config.pins = parsePortPins(current, diff);
    } catch (error) {
        console.warn("Could not read the port pins:", error);
    }
}

export function isPinSwapPending(pins: PortPins): boolean {
    return pins.swapped !== null && pins.wantSwapped !== pins.swapped;
}

/** The state of the "Swap TX/RX" switch of one port. */
export function usePinSwap(port: () => PortPins | undefined) {
    const fcStore = useFlightControllerStore();
    const pins = computed(port);
    const mcuName = computed(() => fcStore.config.targetName);
    const reason = computed(() => {
        if (pins.value?.swapped === null) {
            return i18n.getMessage("portsPinSwapCustom");
        }
        if (pins.value && !canSwapPins(mcuName.value)) {
            const key = pins.value.swapped ? "portsPinSwapUnsupportedSwapped" : "portsPinSwapUnsupported";
            return i18n.getMessage(key, { mcu: mcuName.value });
        }
        return "";
    });

    return reactive({
        visible: computed(() => Boolean(pins.value && mcuName.value)),
        value: computed({
            get: () => pins.value?.wantSwapped ?? false,
            set: (swapped: boolean) => {
                if (pins.value) {
                    pins.value.wantSwapped = swapped;
                }
            },
        }),
        changed: computed(() =>
            Boolean(mcuName.value && pins.value && (isPinSwapPending(pins.value) || fcStore.serialConfig.pinsUnsaved)),
        ),
        // A swap that the MCU cannot do stays usable, so that the user can turn it off.
        disabled: computed(() => reason.value !== "" && !pins.value?.swapped),
        reason,
    });
}

export function dropPendingPinSwaps(): void {
    for (const pins of Object.values(useFlightControllerStore().serialConfig.pins ?? {})) {
        pins.wantSwapped = pins.swapped ?? false;
    }
}

/** Sets both pins of a port and reads them back: only the read-back shows that the FC took them. */
async function sendPins(port: string, tx: string, rx: string) {
    const type = port.startsWith("LPUART") ? "LPUART" : "SERIAL";
    const index = port.replace(/\D/g, "");
    const pins = [
        { resource: `${type}_TX ${index}`, pin: tx },
        { resource: `${type}_RX ${index}`, pin: rx },
    ];

    const replies: string[] = [];
    for (const { resource, pin } of pins) {
        replies.push(...(await cliSend(`resource ${resource} ${pin}`)));
    }
    // Read with the list only: firmware 4.5 fails on `resource <name> <n>` without a pin.
    const list = new Set((await cliSend("resource", { timeoutMs: READ_TIMEOUT_MS })).map((line) => line.trim()));
    for (const { resource, pin } of pins) {
        if (!list.has(`resource ${resource} ${pin}`)) {
            throw new Error(`Could not set ${resource} to ${pin}: ${replies.join(" ")}`);
        }
    }
}

/** Writes the choice of a port. On a failure the previous pins are written back. */
export async function writePortPins(port: string, pins: PortPins, wanted = pins.wantSwapped): Promise<void> {
    const config = useFlightControllerStore().serialConfig;
    const write = (swapped: boolean) => (swapped ? sendPins(port, pins.rx, pins.tx) : sendPins(port, pins.tx, pins.rx));

    try {
        await write(wanted);
    } catch (error) {
        try {
            await write(!wanted);
        } catch (restoreError) {
            console.error("Could not restore the port pins:", restoreError);
            config.pins = null;
            throw withSaveFailureMessage(error, i18n.getMessage("portsPinSwapRestoreFailed"));
        }
        throw error;
    }

    // Leaving the tab during the write resets wantSwapped, so set both.
    pins.swapped = pins.wantSwapped = wanted;
    config.pinsUnsaved = true;
}
