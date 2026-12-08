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

const serial = vi.hoisted(() => ({
    connected: false,
    connectionId: null,
    connect: vi.fn(),
    disconnect: vi.fn(async () => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
}));

vi.mock("../../src/js/serial", () => ({ serial }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));
vi.mock("../../src/js/BuildApi", () => ({
    default: class {
        loadTargets = async () => [{ target: "STM32F405" }];
    },
}));
vi.mock("../../src/js/msp", () => ({
    default: { clearListeners: vi.fn(), disconnect_cleanup: vi.fn(), listen: vi.fn(), promise: vi.fn() },
}));

const { default: AutoDetect } = await import("../../src/js/utils/AutoDetect");
const { createPinia, setActivePinia } = await import("pinia");
const { useDevicesStore } = await import("../../src/stores/devices");
const { default: MSP } = await import("../../src/js/msp");
const { getConnectionManager, __resetConnectionManagerForTests } = await import("../../src/js/connection_manager");

beforeEach(() => {
    __resetConnectionManagerForTests();
    setActivePinia(createPinia());
    const devices = useDevicesStore();
    devices.setDevices("serial", [{ path: "serial_1", displayName: "STM32" }]);
    // A network target: WebSocket resolves connect() with no value.
    devices.portOverride = "ws://10.0.0.1:81";
    devices.select({ type: "manual" });
    serial.connect.mockReset();
    serial.disconnect.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
    // A probe that a test leaves open holds the operation lease. Close it through the real path.
    await AutoDetect.cleanup();
    vi.useRealTimers();
});

describe("AutoDetect.verifyBoard", () => {
    it("keeps a connection whose transport reports success only through the connect event", async () => {
        // WebSocket resolves connect() with no value.
        serial.connect.mockResolvedValue(undefined);

        await AutoDetect.verifyBoard(() => true);

        expect(serial.disconnect).not.toHaveBeenCalled();
    });

    it("tears down once when a failure is reported both by the result and by the connect event", async () => {
        serial.connect.mockImplementation(async () => {
            AutoDetect.onConnect(false);
            return false;
        });

        await AutoDetect.verifyBoard(() => true);

        expect(serial.disconnect).toHaveBeenCalledTimes(1);
    });

    it("tears down a failure reported only through the connect event", async () => {
        serial.connect.mockResolvedValue(undefined);

        await AutoDetect.verifyBoard(() => true);
        AutoDetect.onConnect(false);

        expect(serial.disconnect).toHaveBeenCalledTimes(1);
    });

    it("tears down when connect throws", async () => {
        serial.connect.mockRejectedValue(new Error("boom"));

        await AutoDetect.verifyBoard(() => true);

        expect(serial.disconnect).toHaveBeenCalledTimes(1);
    });
});

describe("AutoDetect target selection", () => {
    beforeEach(() => {
        const devices = useDevicesStore();
        devices.setDevices("serial", []);
        serial.connect.mockResolvedValue(undefined);
    });

    it("probes a listed Bluetooth device when no serial port is listed", async () => {
        const devices = useDevicesStore();
        devices.setDevices("bluetooth", [{ path: "bluetooth_1", displayName: "HM-10" }]);
        devices.select({ type: "bluetooth", id: "bluetooth_1" });

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).toHaveBeenCalledWith({ type: "bluetooth", id: "bluetooth_1" }, expect.anything());
    });

    it("probes a listed bridge when no serial port is listed", async () => {
        const devices = useDevicesStore();
        devices.setDevices("tcp", [{ path: "tcp://10.0.0.2:5761", displayName: "Bridge" }]);
        devices.select({ type: "tcp", id: "tcp://10.0.0.2:5761" });

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).toHaveBeenCalledWith({ type: "tcp", id: "tcp://10.0.0.2:5761" }, expect.anything());
    });

    it("probes a manual target when no serial port is listed", async () => {
        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).toHaveBeenCalledWith({ type: "manual", target: "ws://10.0.0.1:81" }, expect.anything());
    });

    it("does not probe an empty manual target", async () => {
        useDevicesStore().portOverride = "  ";

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
    });

    it("does not probe a selected device that is no longer listed", async () => {
        const devices = useDevicesStore();
        devices.setDevices("serial", [{ path: "serial_2", displayName: "Other" }]);
        devices.select({ type: "serial", id: "serial_1" });

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
    });

    it("does not probe a DFU device", async () => {
        const devices = useDevicesStore();
        devices.setDevices("serial", [{ path: "serial_1", displayName: "STM32" }]);
        devices.setDevices("usb", [{ path: "usb_1", displayName: "DFU" }]);
        devices.select({ type: "usb", id: "usb_1" });

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
    });

    it("does not probe when nothing is selected", async () => {
        const devices = useDevicesStore();
        devices.setDevices("serial", [{ path: "serial_1", displayName: "STM32" }]);
        devices.select(null);

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
    });
});

describe("AutoDetect operation lease", () => {
    beforeEach(() => {
        serial.connect.mockResolvedValue(undefined);
    });

    it("holds the operation lease while the probe runs", async () => {
        await AutoDetect.verifyBoard(() => true);

        expect(getConnectionManager().operation?.owner).toBe("AutoDetect");
        expect(getConnectionManager().busy.value).toBe(true);
    });

    it("does not probe while the session lease is held", async () => {
        getConnectionManager().acquireSession("serial_backend");

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
    });

    it("does not probe while another owner holds the operation lease", async () => {
        getConnectionManager().acquireOperation("flasher");

        await AutoDetect.verifyBoard(() => true);

        expect(serial.connect).not.toHaveBeenCalled();
        expect(getConnectionManager().operation?.owner).toBe("flasher");
    });

    it("releases the lease when the connect fails", async () => {
        serial.connect.mockResolvedValue(false);

        await AutoDetect.verifyBoard(() => true);

        expect(getConnectionManager().held.value).toBe(false);
    });

    it("releases the lease when connect throws", async () => {
        serial.connect.mockRejectedValue(new Error("boom"));

        await AutoDetect.verifyBoard(() => true);

        expect(getConnectionManager().held.value).toBe(false);
    });

    it("closes the port and releases the lease when an MSP request is rejected", async () => {
        vi.mocked(MSP.promise).mockRejectedValueOnce(new Error("MSP timeout"));
        await AutoDetect.verifyBoard(() => true);

        AutoDetect.onConnect(true);
        await vi.waitFor(() => expect(getConnectionManager().held.value).toBe(false));

        expect(serial.disconnect).toHaveBeenCalledTimes(1);
    });

    it("closes the port and releases the lease when the probe hangs", async () => {
        vi.useFakeTimers();
        await AutoDetect.verifyBoard(() => true);
        expect(getConnectionManager().busy.value).toBe(true);

        await vi.advanceTimersByTimeAsync(15000);

        expect(serial.disconnect).toHaveBeenCalledTimes(1);
        expect(getConnectionManager().held.value).toBe(false);
    });
});
