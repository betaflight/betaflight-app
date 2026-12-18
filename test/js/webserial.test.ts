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

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { stubWebDeviceApis } from "./webDeviceApis";
import type { WebSerialPort } from "../../src/js/protocols/WebSerial";

// ---------------------------------------------------------------------------
// WebSerial device identity.
//
// A path is the id of one SerialPort object. The id stays the same while the browser gives
// back the same object. The id changes if the device disconnects and connects again, because
// Chrome makes a new object. These tests show:
//   (a) the same SerialPort object gives the same path for each
//       createPort/loadDevices call (stability),
//   (b) two different SerialPort objects get different paths,
//   (c) the removal of device A does not disconnect device B,
//   (d) selectProtocol sends the new "serial_N" id to WebSerial.
//
// `./devices` is mocked so WebSerial loads without its real import graph.
// ---------------------------------------------------------------------------

vi.mock("../../src/js/protocols/devices", () => ({
    webSerialDevices: [],
    vendorIdNames: { 0x10c4: "CP210", 0x2e3c: "AT32" },
}));

// WebSerial reads the operating system from the app-info store; pin it.
vi.mock("../../src/stores/appInfo", () => ({
    useAppInfoStore: () => ({ operatingSystem: "Linux" }),
}));

// A minimal fake of the W3C SerialPort. Object identity is what matters here —
// each instance stands in for a distinct physical port.
function makeFakePort(usbVendorId = 0x10c4, usbProductId = 0xea60): WebSerialPort {
    const listeners: Record<string, unknown> = {};
    const port = {
        getInfo: () => ({ usbVendorId, usbProductId }),
        open: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        addEventListener: vi.fn((t: string, h: unknown) => {
            listeners[t] = h;
        }),
        removeEventListener: vi.fn(),
        get readable() {
            return {
                getReader: () => ({ read: vi.fn(() => new Promise(() => {})), cancel: vi.fn(), releaseLock: vi.fn() }),
            };
        },
        get writable() {
            return { getWriter: () => ({ write: vi.fn(), releaseLock: vi.fn() }) };
        },
    };
    // Only the members WebSerial uses are faked.
    return port as unknown as WebSerialPort;
}

/** The fake navigator.serial installed in beforeEach. */
const serialApi = () =>
    (globalThis.navigator as Navigator & { serial: { getPorts: (...args: unknown[]) => Promise<WebSerialPort[]> } })
        .serial;

let getPortsResult: WebSerialPort[] = [];

beforeEach(() => {
    getPortsResult = [];
    // Provide a navigator.serial so the WebSerial constructor proceeds past its
    // feature-detection guard.
    Object.defineProperty(globalThis.navigator, "serial", {
        configurable: true,
        value: {
            getPorts: vi.fn(async () => getPortsResult),
            requestPort: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        },
    });
});

afterEach(() => {
    vi.resetModules();
});

async function loadWebSerial() {
    const mod = await import("../../src/js/protocols/WebSerial");
    return mod.default;
}

/** Lists the ports through getPorts(), as the browser gives them, and returns their paths in that order. */
async function listPorts(ws: { getDevices(): Promise<{ path: string }[]> }, ...ports: WebSerialPort[]) {
    getPortsResult = ports;
    return (await ws.getDevices()).map((device) => device.path);
}

describe("WebSerial stable device identity", () => {
    it("(a) returns the same path for the same SerialPort object across repeated createPort calls", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const port = makeFakePort();
        const first = ws.createPort(port);
        const second = ws.createPort(port);

        expect(first.path).toMatch(/^serial_\d+$/);
        expect(second.path).toBe(first.path);
    });

    it("(a) keeps the same path across loadDevices() rebuilds for the reused SerialPort object", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const port = makeFakePort();
        getPortsResult = [port];

        const [pathAfterFirst] = await ws.getDevices();

        // The browser gives back the same object.
        const [pathAfterSecond] = await ws.getDevices();

        expect(pathAfterSecond.path).toBe(pathAfterFirst.path);
    });

    it("(b) assigns distinct paths to two different SerialPort objects", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const a = ws.createPort(makeFakePort());
        const b = ws.createPort(makeFakePort());

        expect(a.path).not.toBe(b.path);
    });

    it("removedDevice event carries the stable path of the removed object only", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const portA = makeFakePort();
        const portB = makeFakePort();
        const [pathA, pathB] = await listPorts(ws, portA, portB);

        const removed: string[] = [];
        ws.addEventListener("removedDevice", (e) => removed.push((e as CustomEvent<{ path: string }>).detail.path));

        ws.handleRemovedDevice(portA);

        expect(removed).toEqual([pathA]);
        expect(removed).not.toContain(pathB);
        // B survives in the map with its own id.
        expect(ws.getNativePort(pathA)).toBeUndefined();
        expect(ws.getNativePort(pathB)).toBe(portB);
    });

    // A plug-in gives a burst of connect events, and loadDevices() keeps only the port that
    // getPorts() reports. The other ports send a disconnect event later. The list does not hold
    // them, so an event for them carries no device. Such an event makes the listeners refresh
    // the list and warn for nothing.
    it("sends no removedDevice event for a port that is not in the list", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const listed = makeFakePort();
        const [path] = await listPorts(ws, listed);

        const removed: unknown[] = [];
        ws.addEventListener("removedDevice", (e) => removed.push((e as CustomEvent).detail));

        ws.handleRemovedDevice(makeFakePort());

        expect(removed).toEqual([]);
        expect(ws.getNativePort(path)).toBe(listed);
    });

    // A burst of device events starts several refreshes at once. getPorts() gives no order
    // guarantee, so an older call can finish last and put a list back that no longer applies.
    it("does not let a slow refresh replace a newer device list", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        await new Promise((resolve) => setTimeout(resolve, 0));

        const older = makeFakePort();
        const newer = makeFakePort();
        let resolveSlow: ((ports: WebSerialPort[]) => void) | undefined;
        vi.mocked(serialApi().getPorts)
            .mockImplementationOnce(() => new Promise((resolve) => (resolveSlow = resolve)))
            .mockImplementationOnce(async () => [newer]);

        const slow = ws.loadDevices();
        await ws.loadDevices();
        const newerPath = ws.createPort(newer).path;
        const olderPath = ws.createPort(older).path;

        expect(ws.getNativePort(newerPath)).toBe(newer);

        resolveSlow?.([older]);
        await slow;

        expect(ws.getNativePort(newerPath)).toBe(newer);
        expect(ws.getNativePort(olderPath)).toBeUndefined();
    });

    it("connect() resolves the live SerialPort via the stable id and sets connectionId to it", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const portA = makeFakePort();
        const portB = makeFakePort();
        const [, pathB] = await listPorts(ws, portA, portB);
        expect(ws.connectionId).toBeNull();

        const ok = await ws.connect(pathB, { baudRate: 115200 });

        expect(ok).toBe(true);
        expect(ws.port).toBe(portB);
        expect(ws.connectionId).toBe(pathB);
        expect(portB.open).toHaveBeenCalledTimes(1);
        expect(portA.open).not.toHaveBeenCalled();

        await ws.disconnect();
        expect(ws.connectionId).toBeNull();
    });

    it("releases the reader lock when the read loop ends", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const port = makeFakePort();
        const reader = { read: vi.fn().mockResolvedValue({ done: true }), cancel: vi.fn(), releaseLock: vi.fn() };
        Object.defineProperty(port, "readable", { get: () => ({ getReader: () => reader }) });
        const [path] = await listPorts(ws, port);

        await ws.connect(path, { baudRate: 115200 });
        await vi.waitFor(() => expect(reader.releaseLock).toHaveBeenCalled());

        await ws.disconnect();
        // A cancel of a released reader throws a TypeError, so the close does not cancel it.
        expect(reader.cancel).not.toHaveBeenCalled();
    });

    it("cancels the reader on close while the read loop waits for data", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const port = makeFakePort();
        // As a real reader: cancel() ends the pending read with { done: true }.
        let endRead: (result: ReadableStreamReadResult<Uint8Array>) => void = () => {};
        const reader = {
            read: vi.fn(
                () =>
                    new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
                        endRead = resolve;
                    }),
            ),
            cancel: vi.fn(async () => {
                endRead({ done: true, value: undefined });
            }),
            releaseLock: vi.fn(),
        };
        Object.defineProperty(port, "readable", { get: () => ({ getReader: () => reader }) });
        const [path] = await listPorts(ws, port);

        await ws.connect(path, { baudRate: 115200 });
        await vi.waitFor(() => expect(reader.read).toHaveBeenCalled());
        await ws.disconnect();

        expect(reader.cancel).toHaveBeenCalledTimes(1);
        expect(reader.releaseLock).toHaveBeenCalledTimes(1);
        // The port can close only when its readable stream has no lock.
        expect(reader.releaseLock.mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(port.close).mock.invocationCallOrder[0],
        );
    });

    it("getNativePort() returns the underlying SerialPort for a stable id", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();

        const port = makeFakePort();
        const [path] = await listPorts(ws, port);

        expect(ws.getNativePort(path)).toBe(port);
        expect(ws.getNativePort("serial_999")).toBeUndefined();
    });
});

describe("WebSerial handle map", () => {
    it("getDevices() gives entries without the SerialPort", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        getPortsResult = [makeFakePort(0x10c4, 0xea60)];

        const [entry] = await ws.getDevices();

        expect(entry).toEqual({
            path: expect.stringMatching(/^serial_\d+$/),
            displayName: "Betaflight CP210",
            vendorId: 0x10c4,
            productId: 0xea60,
        });
    });

    it("a change to the returned list does not change the next getDevices() result", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        const [pathA, pathB] = await listPorts(ws, makeFakePort(), makeFakePort());
        const listed = await ws.getDevices();
        listed.reverse();
        listed[0].path = "changed";
        // A failed refresh keeps the map, so the next result comes from the same map.
        vi.mocked(serialApi().getPorts).mockRejectedValueOnce(new Error("refresh failed"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        expect((await ws.getDevices()).map((device) => device.path)).toEqual([pathA, pathB]);
        vi.restoreAllMocks();
    });

    it("sends addedDevice and removedDevice once each, with the path (regression guard)", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        const port = makeFakePort();
        const events: string[] = [];
        ws.addEventListener("addedDevice", (e) =>
            events.push(`added ${(e as CustomEvent<{ path: string }>).detail.path}`),
        );
        ws.addEventListener("removedDevice", (e) =>
            events.push(`removed ${(e as CustomEvent<{ path: string }>).detail.path}`),
        );

        const { path } = ws.handleNewDevice(port);
        ws.handleRemovedDevice(port);
        ws.handleRemovedDevice(port);

        expect(events).toEqual([`added ${path}`, `removed ${path}`]);
    });

    it("a permission grant for a listed port returns its entry and sends no addedDevice", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        const port = makeFakePort();
        const [path] = await listPorts(ws, port);
        vi.mocked(
            (serialApi() as unknown as { requestPort: () => Promise<WebSerialPort> }).requestPort,
        ).mockResolvedValue(port);
        const added = vi.fn();
        ws.addEventListener("addedDevice", added);

        const granted = await ws.requestPermissionDevice();

        expect(granted).toEqual({ path, displayName: "Betaflight CP210", vendorId: 0x10c4, productId: 0xea60 });
        expect(added).not.toHaveBeenCalled();
    });
});

// The STM32 serial bootloader needs even parity. The configurator names the line options
// parityBit and stopBits ("one"); Web Serial reads parity and stopBits (1 or 2).
describe("WebSerial line options", () => {
    it("maps the configurator options to the Web Serial names and values", async () => {
        const { webSerialOpenOptions } = await import("../../src/js/protocols/WebSerial");

        expect(webSerialOpenOptions({ baudRate: 115200, parityBit: "even", stopBits: "one" })).toEqual({
            baudRate: 115200,
            parity: "even",
            stopBits: 1,
        });
        expect(webSerialOpenOptions({ baudRate: 57600, stopBits: "two" })).toEqual({ baudRate: 57600, stopBits: 2 });
        expect(webSerialOpenOptions({ baudRate: 115200 })).toEqual({ baudRate: 115200 });
    });

    it("refuses a parity or a stop-bits value that Web Serial cannot use", async () => {
        const { webSerialOpenOptions } = await import("../../src/js/protocols/WebSerial");

        expect(() => webSerialOpenOptions({ baudRate: 115200, stopBits: "1.5" })).toThrow(/1\.5 stop bits/);
        expect(() => webSerialOpenOptions({ baudRate: 115200, parityBit: "mark" })).toThrow(/parity: mark/);
    });

    it("connect() opens the port with the mapped options", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        const port = makeFakePort();
        const [path] = await listPorts(ws, port);

        const ok = await ws.connect(path, { baudRate: 115200, parityBit: "even", stopBits: "one" });

        expect(ok).toBe(true);
        expect(port.open).toHaveBeenCalledWith({ baudRate: 115200, parity: "even", stopBits: 1 });
        await ws.disconnect();
    });

    it("connect() fails without an open when a stop-bits value is not valid", async () => {
        const WebSerial = await loadWebSerial();
        const ws = new WebSerial();
        const port = makeFakePort();
        const [path] = await listPorts(ws, port);
        vi.spyOn(console, "error").mockImplementation(() => {});

        const ok = await ws.connect(path, { baudRate: 115200, stopBits: "1.5" });

        expect(ok).toBe(false);
        expect(port.open).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });
});

describe("(d) selectProtocol routes the stable serial id to WebSerial", () => {
    // The platform registry makes a slot only for a web API the browser has. Give the browser
    // Web Bluetooth too, so the other address types have their slots.
    let restoreApis: () => void;
    beforeEach(() => {
        restoreApis = stubWebDeviceApis("bluetooth");
    });

    afterEach(() => {
        restoreApis();
    });

    // Exercises the REAL serial.selectProtocol on the exported singleton, proving
    // "serial_N" falls through to the WebSerial protocol (not virtual/tcp/bt).
    it("routes serial_0 / serial_42 to the WebSerial protocol", async () => {
        const { serial } = await import("../../src/js/serial");

        expect(serial.selectProtocol({ type: "serial", id: "serial_0" })?.constructor.name).toBe("WebSerial");
        expect(serial.selectProtocol({ type: "serial", id: "serial_42" })?.constructor.name).toBe("WebSerial");
    });

    it("still routes the other address types to their protocols", async () => {
        const { serial } = await import("../../src/js/serial");

        expect(serial.selectProtocol({ type: "virtual", apiVersion: "1.46.0" })?.constructor.name).toBe(
            "VirtualSerial",
        );
        expect(serial.selectProtocol({ type: "bluetooth", id: "bluetooth-abc" })?.constructor.name).toBe(
            "WebBluetooth",
        );
        expect(serial.selectProtocol({ type: "manual", target: "tcp://127.0.0.1:5761" })?.constructor.name).toBe(
            "Websocket",
        );
    });

    it("never routes a manual target to the virtual transport", async () => {
        const { serial } = await import("../../src/js/serial");

        expect(serial.selectProtocol({ type: "manual", target: "virtual" })?.constructor.name).toBe("WebSerial");
    });
});
