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

/**
 * Makes the transport's next close wait until the test ends it, and keeps the close as a real
 * transport does. The close event comes first, then the close resolves.
 */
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

    it("gives up an open that waits when a new close starts", async () => {
        const finishFirst = holdClose(transport);
        void serial.disconnect();
        const connected = serial.connect(VIRTUAL);

        const finishSecond = holdClose(transport);
        void serial.disconnect();

        await expect(connected).resolves.toBe(false);
        finishFirst();
        finishSecond();
        await transport.waitForClose();
        expect(opened).not.toHaveBeenCalled();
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

    it("forwards the disconnect event of a close that no connect replaced", async () => {
        const finishClose = holdClose(transport);
        const events = recordLifecycle();
        const closed = serial.disconnect();

        finishClose();
        await closed;
        events.stop();

        expect(events.seen).toEqual(["disconnect"]);
    });

    it("logs a close that fails, and forgets it", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(transport, "disconnect").mockRejectedValueOnce(new Error("close failed"));

        await serial.disconnect();
        expect(console.error).toHaveBeenCalled();
    });
});

// Most transports cannot stop an open that has started (WebSocket onopen, WebSerial port.open).
// A connect attempt that is given up must not leave such a link open with nobody listening.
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

    it("closes the link and drops its connect event when it completes", async () => {
        const events = recordLifecycle();
        const connected = serial.connect(VIRTUAL);

        serial.cancelPendingOpen();
        completeOpen(true);
        events.stop();

        await expect(connected).resolves.toBe(false);
        expect(events.seen).toEqual([]);
        expect(transport.disconnect).toHaveBeenCalledTimes(1);
    });

    it("drops the failed result of an open that was given up, and closes nothing", async () => {
        const events = recordLifecycle();
        const connected = serial.connect(VIRTUAL);

        serial.cancelPendingOpen();
        completeOpen(false);
        events.stop();

        await expect(connected).resolves.toBe(false);
        expect(events.seen).toEqual([]);
        expect(transport.disconnect).not.toHaveBeenCalled();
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

    it("logs a failed close of a given-up open, and does not leave it unhandled", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(transport.disconnect).mockImplementationOnce(() => {
            throw new Error("close failed");
        });
        const connected = serial.connect(VIRTUAL);
        serial.cancelPendingOpen();

        completeOpen(true);
        await connected;

        await vi.waitFor(() =>
            expect(error).toHaveBeenCalledWith(
                expect.stringContaining("Close of a given-up open failed"),
                expect.any(Error),
            ),
        );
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
