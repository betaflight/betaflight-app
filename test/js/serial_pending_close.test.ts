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
import { serial, type SerialProtocol } from "../../src/js/serial";

// A connect made while the facade still closes a link: the transport opens only after its own
// close (SerialTransport), and the events of that close do not reach the listeners of the new
// link, however long the close takes.

const VIRTUAL = { type: "virtual", apiVersion: "1.47.0" } as const;

/** The base-class close tracking, which a real transport uses from disconnect(). */
type Tracking = { trackClose<T>(close: Promise<T>): Promise<T> };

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
        serial._closing = null;
        opened = vi.fn<() => void>();
        // Opens as a real transport does: after its own close.
        vi.spyOn(transport, "connect").mockImplementation(async () => {
            await transport.waitForClose();
            opened();
            transport.dispatchEvent(new CustomEvent("connect", { detail: true }));
            return true;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        serial._protocol = null;
        serial._closing = null;
    });

    it("calls the transport at once; the transport opens after its close", async () => {
        const finishClose = holdClose(transport);
        const closed = serial.disconnect();

        const connected = serial.connect(VIRTUAL);
        expect(transport.connect).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        expect(opened).not.toHaveBeenCalled();

        finishClose();
        await closed;
        await connected;
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it("drops the disconnect event of the replaced close, and forwards the new connect", async () => {
        const finishClose = holdClose(transport);
        const events = recordLifecycle();
        const closed = serial.disconnect();
        const connected = serial.connect(VIRTUAL);

        finishClose();
        await closed;
        await connected;
        events.stop();

        expect(events.seen).toEqual(["connect"]);
    });

    it("drops the event of a replaced close that ends late, with no time limit", async () => {
        vi.useFakeTimers();
        const finishClose = holdClose(transport);
        const events = recordLifecycle();
        const closed = serial.disconnect();
        const connected = serial.connect(VIRTUAL);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(opened).not.toHaveBeenCalled();

        finishClose();
        await closed;
        await connected;
        events.stop();

        expect(events.seen).toEqual(["connect"]);
        expect(serial._closing).toBeNull();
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
        expect(serial._closing).toBeNull();
    });
});
