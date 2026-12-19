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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_TIMEOUT_MS, serial, type SerialProtocol } from "../../src/js/serial";

// A connect made while a link still closes: the facade opens the transport after its close, and
// the events of that close do not reach the listeners of the new link.

const VIRTUAL = { type: "virtual", apiVersion: "1.47.0" } as const;

/** The base-class close tracking, which a real transport uses from disconnect(). */
type Tracking = { trackClose(close: Promise<boolean>): Promise<boolean> };

function virtualSlot(): SerialProtocol {
    return serial._protocols.find((p) => p.name === "virtual")!.instance;
}

/** Holds the next close of the transport until the test ends it. The close event comes first. */
function holdClose(transport: SerialProtocol) {
    let finish!: () => void;
    vi.spyOn(transport, "disconnect").mockImplementationOnce(() =>
        (transport as unknown as Tracking).trackClose(
            new Promise<boolean>((resolve) => {
                finish = () => {
                    transport.dispatchEvent(new CustomEvent("disconnect", { detail: true }));
                    resolve(true);
                };
            }),
        ),
    );
    return () => finish();
}

function recordLifecycle() {
    const seen: string[] = [];
    const handler = (event: Event) => seen.push(event.type);
    for (const type of ["connect", "disconnect"]) {
        serial.addEventListener(type, handler);
    }
    const stop = () => {
        for (const type of ["connect", "disconnect"]) {
            serial.removeEventListener(type, handler);
        }
    };
    return { seen, stop };
}

describe("serial facade — a connect during a close", () => {
    let transport: SerialProtocol;
    let opened: () => void;

    beforeEach(() => {
        transport = virtualSlot();
        serial._protocol = transport;
        opened = vi.fn<() => void>();
        vi.spyOn(transport, "connect").mockImplementation(async () => {
            opened();
            transport.dispatchEvent(new CustomEvent("connect", { detail: true }));
            return true;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        serial._protocol = null;
    });

    it("opens the transport after its close, and drops the event of that close", async () => {
        const finishClose = holdClose(transport);
        const events = recordLifecycle();
        const closed = serial.disconnect();
        const connected = serial.connect(VIRTUAL);
        await Promise.resolve();
        expect(opened).not.toHaveBeenCalled();

        finishClose();
        await closed;
        await expect(connected).resolves.toBe(true);
        events.stop();

        expect(opened).toHaveBeenCalledTimes(1);
        expect(events.seen).toEqual(["connect"]);
    });

    it("fails an open when the close does not end in time, and opens after the close", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const finishClose = holdClose(transport);
        const events = recordLifecycle();
        void serial.disconnect();

        const failed = serial.connect(VIRTUAL);
        await vi.advanceTimersByTimeAsync(CLOSE_TIMEOUT_MS);
        await expect(failed).resolves.toBe(false);
        expect(opened).not.toHaveBeenCalled();
        expect(transport.closing).toBe(true);

        finishClose();
        await transport.waitForClose();
        await expect(serial.connect(VIRTUAL)).resolves.toBe(true);
        events.stop();

        expect(opened).toHaveBeenCalledTimes(1);
        expect(events.seen).toEqual(["connect", "disconnect", "connect"]);
    });

    it("cancels an open that waits, at once, also when the close does not end", async () => {
        const finishClose = holdClose(transport);
        void serial.disconnect();
        const connected = serial.connect(VIRTUAL);

        serial.cancelPendingOpen();
        await expect(connected).resolves.toBe(false);

        finishClose();
        await transport.waitForClose();
        expect(opened).not.toHaveBeenCalled();
    });
});

// Most transports cannot stop an open that has started. A given-up open must not leave a link open.
describe("serial facade — an open that has started and is given up", () => {
    let transport: SerialProtocol;
    let completeOpen: (opened: boolean) => void;

    beforeEach(() => {
        transport = virtualSlot();
        serial._protocol = transport;
        // An open that runs until the test completes it, and does not check a cancel.
        vi.spyOn(transport, "connect").mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    completeOpen = (opened) => {
                        transport.dispatchEvent(new CustomEvent("connect", { detail: opened }));
                        resolve(opened);
                    };
                }),
        );
        vi.spyOn(transport, "disconnect").mockResolvedValue(true);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        serial._protocol = null;
    });

    it.each([
        [true, 1],
        [false, 0],
    ])("drops the connect event of an open that completes with %s, and closes %i links", async (result, closes) => {
        const events = recordLifecycle();
        const connected = serial.connect(VIRTUAL);

        serial.cancelPendingOpen();
        completeOpen(result);
        events.stop();

        await expect(connected).resolves.toBe(false);
        expect(events.seen).toEqual([]);
        expect(transport.disconnect).toHaveBeenCalledTimes(closes);
    });

    // The reboot loop starts a new retry about 1 s after it gives one up.
    it("refuses a new open on the transport while one that was given up runs, and closes the old one", async () => {
        const first = serial.connect(VIRTUAL);
        const completeFirst = completeOpen;
        serial.cancelPendingOpen();

        const events = recordLifecycle();
        await expect(serial.connect(VIRTUAL)).resolves.toBe(false);
        expect(events.seen).toEqual(["connect"]); // the refusal: "connect" false
        expect(transport.connect).toHaveBeenCalledTimes(1);

        completeFirst(true); // the old open completes late
        events.stop();
        await expect(first).resolves.toBe(false);
        expect(transport.disconnect).toHaveBeenCalledTimes(1);
        expect(events.seen).toEqual(["connect"]); // its own event was dropped

        const third = serial.connect(VIRTUAL); // the transport is free again
        completeOpen(true);
        await expect(third).resolves.toBe(true);
    });

    it("closes an open that was given up also when another transport is current now", async () => {
        const first = serial.connect(VIRTUAL);
        serial.cancelPendingOpen();
        serial._protocol = serial._protocols.find((p) => p.instance !== transport)!.instance;

        completeOpen(true);
        await first;

        expect(transport.disconnect).toHaveBeenCalledTimes(1);
    });

    it("does nothing when no open runs", async () => {
        const connected = serial.connect(VIRTUAL);
        completeOpen(true);
        await connected;

        serial.cancelPendingOpen();
        const events = recordLifecycle();
        transport.dispatchEvent(new CustomEvent("disconnect", { detail: true }));
        events.stop();

        expect(events.seen).toEqual(["disconnect"]);
        expect(transport.disconnect).not.toHaveBeenCalled();
    });
});
