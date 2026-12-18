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
import { computed, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";

// ---------------------------------------------------------------------------
// discovery pulls in ConfigStorage, the serial facade, the DFU protocol,
// the EventBus and compatibility probes. We mock each so the singleton loads in
// isolation and we can exercise selectActivePort() directly.
//
// This file pins behavior around the "preset -> virtual" regression: after a
// save/reboot with expert mode + showVirtualMode enabled, if the real port is
// transiently gone, selectActivePort() must NOT silently pick the "virtual"
// device. The durable fix gates the expert-mode virtual/manual fallback on
// getConnectionState().isReconnecting being false — see the tests below.
// ---------------------------------------------------------------------------

const { serial, dfuProtocol, isExpertModeEnabled, isAndroid } = vi.hoisted(() => {
    return {
        serial: {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            getDevices: vi.fn(async (): Promise<Array<{ path: string; displayName: string }>> => []),
            requestPermissionDevice: vi.fn(),
        },
        dfuProtocol: {
            getDevices: vi.fn(async () => []),
            requestPermission: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        },
        isExpertModeEnabled: vi.fn(() => true),
        isAndroid: vi.fn(() => false),
    };
});

vi.mock("../../src/js/serial", () => ({
    __esModule: true,
    serial,
}));

// The platform registry has its own tests (platform.test.ts). Here it offers every device type.
vi.mock("../../src/js/platform", () => ({
    __esModule: true,
    getDfuProtocol: () => dfuProtocol,
    getPlatformOptions: () => ({ serial: true, bluetooth: true, usb: true, tcp: true }),
}));

vi.mock("../../src/js/utils/isExpertModeEnabled", () => ({
    __esModule: true,
    isExpertModeEnabled,
}));

vi.mock("../../src/components/eventBus", () => ({
    __esModule: true,
    EventBus: { $on: vi.fn(), $emit: vi.fn() },
}));

vi.mock("../../src/js/ConfigStorage", () => ({
    __esModule: true,
    get: (key: string, fallback: unknown) => ({ [key]: fallback }),
    set: vi.fn(),
}));

vi.mock("../../src/js/utils/checkCompatibility", () => ({
    __esModule: true,
    checkCompatibility: vi.fn(),
    isAndroid,
    isNetworkOnlyBrowser: () => false,
}));

import Discovery from "../../src/js/discovery";
import { EventBus } from "../../src/components/eventBus";
import { useConnectionStore } from "../../src/stores/connection";
import { useDevicesStore } from "../../src/stores/devices";
import type { DeviceAddress, ListedAddress, ListedType } from "../../src/js/device_address";

const devices = () => useDevicesStore();
/** A listed-device address. */
const at = (type: ListedType, id: string): ListedAddress => ({ type, id }) as ListedAddress;
/** The address of a device entry in a list. */
const listed = (type: ListedType, device: { path: string }): ListedAddress => at(type, device.path);
import { getConnectionManager, getConnectionState } from "../../src/stores/connectionInstances";
import { registerLeaseLink, type LeaseLink } from "../../src/js/connection_manager";

// "Reconnect in progress" is now the connection state being in REBOOTING/RECONNECTING
// while the previously-selected port stays put (was a frozen reconnect token, and
// before that Discovery.pinnedReconnectTarget). Helper to simulate it: select the
// device, then enter the reconnect window.
function pinReconnectTarget(address: DeviceAddress) {
    devices().selected = address;
    getConnectionState().requestReboot();
}

function resetPortHandler() {
    vi.clearAllMocks();
    setActivePinia(createPinia());
    isExpertModeEnabled.mockReturnValue(true);
    isAndroid.mockReturnValue(false);
    devices().lists.serial = [];
    devices().lists.usb = [];
    devices().lists.bluetooth = [];
    devices().lists.tcp = [];
    devices().showVirtualMode = false;
    devices().showManualMode = false;
    devices().selected = null;
}

describe("Discovery.selectActivePort — preset/reboot -> virtual regression", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    // FIXED behavior. While a reconnect is in progress (isReconnecting), the rebooting device
    // is only transiently gone from the lists. selectActivePort() must NOT hijack the selection
    // with the expert-mode "virtual" fallback; it keeps the previously-selected real target so
    // the device re-selects itself once it re-enumerates.
    it("does NOT select 'virtual' when the real port is transiently gone during a reboot (expert + showVirtualMode on)", () => {
        // Reboot in progress: the real serial device has briefly dropped off the list, and the
        // connection state is in the reconnect window aimed at the device we are reconnecting to.
        devices().lists.serial = [];
        devices().lists.usb = [];
        devices().lists.bluetooth = [];
        pinReconnectTarget(at("serial", "/dev/ttyACM0"));

        // Expert mode + virtual mode are both enabled (the regression's precondition).
        isExpertModeEnabled.mockReturnValue(true);
        devices().showVirtualMode = true;

        const selected = Discovery.selectActivePort();

        // The selection must not be hijacked to "virtual" mid-reboot — it stays on the pinned target.
        expect(selected).not.toEqual({ type: "virtual" });
        expect(devices().selected).not.toEqual({ type: "virtual" });
        expect(devices().selected).toEqual(at("serial", "/dev/ttyACM0"));
    });

    // Companion: when NO reconnect is in progress (isReconnecting false), the normal startup
    // expert-mode fallback still surfaces "virtual". This pins that the guard is scoped to the
    // reconnect window and does not break ordinary virtual-mode selection.
    it("still falls back to 'virtual' on normal startup (no reconnect pinned)", () => {
        devices().lists.serial = [];
        isExpertModeEnabled.mockReturnValue(true);
        devices().showVirtualMode = true;

        const selected = Discovery.selectActivePort();

        expect(selected).toEqual({ type: "virtual" });
        expect(devices().selected).toEqual({ type: "virtual" });
    });

    // The same guard applies to the "manual" fallback during a reconnect.
    it("does NOT select 'manual' while a reconnect is pinned (expert + showManualMode on)", () => {
        devices().lists.serial = [];
        pinReconnectTarget(at("bluetooth", "bluetooth-0011"));
        isExpertModeEnabled.mockReturnValue(true);
        devices().showManualMode = true;

        const selected = Discovery.selectActivePort();

        expect(selected).not.toEqual({ type: "manual" });
        expect(devices().selected).toEqual(at("bluetooth", "bluetooth-0011"));
    });

    it("does NOT select 'virtual' when expert mode is off (even if showVirtualMode is on)", () => {
        devices().lists.serial = [];
        isExpertModeEnabled.mockReturnValue(false);
        devices().showVirtualMode = true;

        const selected = Discovery.selectActivePort();

        expect(selected).not.toEqual({ type: "virtual" });
        expect(devices().selected).toBeNull();
    });

    // On Android, Connect asks for USB permission only while nothing is selected. A virtual or
    // manual default would take that press, so a fresh install could never reach the FC.
    it("leaves 'noselection' on Android so Connect requests USB permission (expert + virtual + manual on)", () => {
        isAndroid.mockReturnValue(true);
        isExpertModeEnabled.mockReturnValue(true);
        devices().showVirtualMode = true;
        devices().showManualMode = true;

        const selected = Discovery.selectActivePort();

        expect(selected).toBeFalsy();
        expect(devices().selected).toBeNull();
    });

    it("still selects a permitted serial port on Android", () => {
        isAndroid.mockReturnValue(true);
        devices().showVirtualMode = true;
        devices().lists.serial = [{ path: "capacitor-1155:22336:2002", displayName: "Betaflight STM32" }];

        expect(Discovery.selectActivePort()).toEqual(at("serial", "capacitor-1155:22336:2002"));
    });
});

// The connected device is a lookup: the session address, else the address of the link that the
// operation lease opened. No transport state is read. The port names here are not recognised by
// the device filter, so only the lookup can return them.
describe("Discovery.selectActivePort — connected device", () => {
    const OTHER = { path: "/dev/ttyACM0", displayName: "other" };
    const DFU = { path: "usb_316B387E3331", displayName: "other" };

    beforeEach(() => {
        resetPortHandler();
        devices().lists.serial = [OTHER];
    });

    it.each([
        ["serial", "/dev/ttyACM0"],
        ["bluetooth", "bluetooth_ab12"],
        ["tcp", "tcp://10.1.1.208:5761"],
    ] as const)("returns the %s device of the session", (type, path) => {
        devices().lists[type] = [{ path, displayName: "other" }];
        useConnectionStore().connectedTo = at(type, path);

        expect(Discovery.selectActivePort()).toEqual(at(type, path));
    });

    it("returns the device of the link that an operation lease opened, with no session", () => {
        const lease = getConnectionManager().acquireOperation("auto_backup")!;
        lease.linkAddress = at("serial", OTHER.path);

        expect(Discovery.selectActivePort()).toEqual(at("serial", OTHER.path));
        lease.release();
    });

    it("returns the DFU device that the flash lease opened", () => {
        devices().lists.usb = [DFU];
        const lease = getConnectionManager().acquireOperation("firmware_flasher", { flash: true })!;
        lease.linkAddress = at("usb", DFU.path);

        expect(Discovery.selectActivePort()).toEqual(at("usb", DFU.path));
        lease.release();
    });

    // Regression guard.
    it("returns no device for an open DFU device that is not listed", () => {
        const fallback = Discovery.selectActivePort();
        const lease = getConnectionManager().acquireOperation("firmware_flasher", { flash: true })!;
        lease.linkAddress = at("usb", DFU.path);

        expect(Discovery.selectActivePort()).toEqual(fallback);
        lease.release();
    });

    // Regression guard: the lease is no longer the operation lease after the release.
    it("does not keep the device after the lease is released", () => {
        const fallback = Discovery.selectActivePort();
        const lease = getConnectionManager().acquireOperation("auto_backup")!;
        lease.linkAddress = at("serial", OTHER.path);
        lease.release();

        expect(Discovery.selectActivePort()).toEqual(fallback);
    });

    // A DFU device appears after a reboot to DFU: it is the suggestion of the add, and the flash
    // continues only when the selection follows it. Regression guard: the serial link of the
    // flash lease was disconnected before the DFU device appears (webstm32.reboot()).
    it("follows a new DFU device under the flash lease once its serial link is closed", async () => {
        devices().lists.usb = [DFU];
        const lease = getConnectionManager().acquireOperation("firmware_flasher", { flash: true })!;
        lease.linkAddress = at("serial", OTHER.path);
        registerLeaseLink({ disconnect: vi.fn(async () => true) } as unknown as LeaseLink);
        await lease.disconnect();
        registerLeaseLink(null);

        expect(Discovery.selectActivePort(at("usb", DFU.path))).toEqual(at("usb", DFU.path));
        lease.release();
    });
});

// All permission requests of the app go through Discovery (#5889 task 24). The flasher connects
// to the address that it returns, so it must be the granted device.
describe("Discovery.requestDevicePermission", () => {
    const DFU = { path: "usb_316B387E3331", displayName: "STM32 BOOTLOADER" };
    const CONNECTED = { path: "/dev/ttyACM0", displayName: "other" };

    beforeEach(() => {
        resetPortHandler();
    });

    it("returns the granted DFU device, lists it and selects it", async () => {
        dfuProtocol.requestPermission.mockResolvedValueOnce(DFU);
        dfuProtocol.getDevices.mockResolvedValueOnce([DFU] as never);

        await expect(Discovery.requestDevicePermission("usb")).resolves.toEqual(at("usb", DFU.path));
        expect(devices().lists.usb.map((device) => device.path)).toEqual([DFU.path]);
        expect(devices().selected).toEqual(at("usb", DFU.path));
    });

    it("returns the granted serial device", async () => {
        serial.requestPermissionDevice.mockResolvedValueOnce(CONNECTED);
        serial.getDevices.mockResolvedValueOnce([CONNECTED]);

        await expect(Discovery.requestDevicePermission("serial")).resolves.toEqual(at("serial", CONNECTED.path));
    });

    it("returns the granted device when the selection stays on the connected device", async () => {
        devices().lists.serial = [CONNECTED];
        useConnectionStore().connectedTo = at("serial", CONNECTED.path);
        dfuProtocol.requestPermission.mockResolvedValueOnce(DFU);
        dfuProtocol.getDevices.mockResolvedValueOnce([DFU] as never);

        await expect(Discovery.requestDevicePermission("usb")).resolves.toEqual(at("usb", DFU.path));
    });

    it("returns the granted device when a manual target keeps the selection", async () => {
        useConnectionStore().connectedTo = { type: "manual", target: "tcp://10.0.0.1:5761" };
        devices().selected = { type: "manual" };
        dfuProtocol.requestPermission.mockResolvedValueOnce(DFU);
        dfuProtocol.getDevices.mockResolvedValueOnce([DFU] as never);

        await expect(Discovery.requestDevicePermission("usb")).resolves.toEqual(at("usb", DFU.path));
        expect(devices().selected).toEqual({ type: "manual" });
    });

    it("returns null when the user cancels", async () => {
        dfuProtocol.requestPermission.mockResolvedValueOnce(null as never);

        await expect(Discovery.requestDevicePermission("usb")).resolves.toBeNull();
    });

    it("returns null when the request fails", async () => {
        dfuProtocol.requestPermission.mockRejectedValueOnce(new Error("blocked"));

        await expect(Discovery.requestDevicePermission("usb")).resolves.toBeNull();
    });
});

// The serial facade forwards the device events of every transport and of the DFU protocol, tagged
// with their source. Discovery listens to it only.
describe("Discovery device events", () => {
    const FC = { path: "serial_1", displayName: "Betaflight STM Electronics" };
    const DFU = { path: "usb_316B387E3331", displayName: "STM32 BOOTLOADER" };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** The listener that initialize() added to the serial facade for an event. */
    function facadeListener(type: string): (event: Event) => void {
        const call = serial.addEventListener.mock.calls.find(([name]) => name === type);
        return call![1] as (event: Event) => void;
    }
    const send = (type: string, detail: unknown) => facadeListener(type)(new CustomEvent(type, { detail }));
    const emits = (name: string) => vi.mocked(EventBus.$emit).mock.calls.filter(([event]) => event === name);

    beforeEach(async () => {
        resetPortHandler();
        Discovery.initialize();
        // initialize() refreshes every list; the tests count only the work of their own event.
        await flush();
        vi.mocked(EventBus.$emit).mockClear();
        serial.getDevices.mockClear();
        dfuProtocol.getDevices.mockClear();
    });

    // A spy on selectActivePort must not outlive a failed test.
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("listens to the serial facade only, not to the DFU protocol", () => {
        expect(dfuProtocol.addEventListener).not.toHaveBeenCalled();
    });

    it("sends one auto-select-usb-device for a DFU device, and no serial auto-select", async () => {
        dfuProtocol.getDevices.mockResolvedValueOnce([DFU] as never);
        send("addedDevice", { ...DFU, protocolType: "usb" });
        await flush();

        expect(emits("device-handler:auto-select-usb-device")).toEqual([
            ["device-handler:auto-select-usb-device", DFU.path],
        ]);
        expect(emits("device-handler:auto-select-serial-device")).toEqual([]);
    });

    // Regression guard: the rules below are kept from the two handlers that this one replaced.
    it("sends one auto-select-serial-device for a serial device", async () => {
        serial.getDevices.mockResolvedValueOnce([FC]);
        send("addedDevice", { ...FC, protocolType: "serial" });
        await flush();

        expect(emits("device-handler:auto-select-serial-device")).toEqual([
            ["device-handler:auto-select-serial-device", FC.path],
        ]);
        expect(emits("device-handler:auto-select-usb-device")).toEqual([]);
    });

    it.each([
        ["usb", DFU],
        ["serial", FC],
    ] as const)("sends device-removed for a removed %s device that was selected", async (type, device) => {
        devices().lists[type] = [device];
        devices().selected = at(type, device.path);
        send("removedDevice", { ...device, protocolType: type });
        await flush();

        expect(emits("device-handler:device-removed")).toEqual([["device-handler:device-removed", device.path]]);
    });

    it("selects again after a DFU removal, also when another device was selected", async () => {
        devices().lists.serial = [FC];
        devices().lists.usb = [DFU];
        devices().selected = at("serial", FC.path);
        const select = vi.spyOn(Discovery, "selectActivePort");
        send("removedDevice", { ...DFU, protocolType: "usb" });
        await flush();

        expect(select).toHaveBeenCalled();
        expect(emits("device-handler:device-removed")).toEqual([]);
    });

    it("does not select again after a serial removal when another device was selected", async () => {
        const OTHER = { path: "serial_2", displayName: "other" };
        devices().lists.serial = [FC, OTHER];
        devices().selected = at("serial", FC.path);
        const select = vi.spyOn(Discovery, "selectActivePort");
        send("removedDevice", { ...OTHER, protocolType: "serial" });
        await flush();

        expect(select).not.toHaveBeenCalled();
        expect(emits("device-handler:device-removed")).toEqual([]);
    });

    it("refreshes the serial list for a removal with no path and no tag", async () => {
        send("removedDevice", undefined);
        await flush();

        expect(serial.getDevices).toHaveBeenCalledWith("serial");
        expect(dfuProtocol.getDevices).not.toHaveBeenCalled();
    });
});

describe("Discovery.selectActivePort — open manual link", () => {
    const FC = { path: "/dev/ttyACM0", displayName: "Betaflight STM Electronics" };
    const MANUAL_TARGET = "tcp://192.168.4.1:5761";
    const MANUAL = { type: "manual" } as const;

    /** A device event for the FC: the result of selectActivePort() when the FC is added. */
    const addFc = () => Discovery.selectActivePort(listed("serial", FC));

    /** Save and Reboot closed the manual link, and the window waits for the manual target. */
    const waitForManualReboot = () => {
        getConnectionState().requestReboot(20000, { address: { ...MANUAL, target: MANUAL_TARGET }, device: null });
        useConnectionStore().connectedTo = null;
    };

    beforeEach(() => {
        resetPortHandler();
        devices().selected = MANUAL;
        devices().lists.serial = [FC];
    });

    // A manual target is in no device list. A device event while its link is open must not move
    // the selection to the new device: a Save and Reboot would then wait for, and reconnect to,
    // the wrong device.
    it("keeps the manual selection when a device is added while the manual link is open", () => {
        useConnectionStore().connectedTo = { ...MANUAL, target: MANUAL_TARGET };

        expect(addFc()).toEqual(MANUAL);
        expect(devices().selected).toEqual(MANUAL);
    });

    // Save and Reboot closes the manual link at the flush. The target does not come back in a
    // list, so the reboot cannot find it there: the selection must stay until the window ends.
    it("keeps the manual selection while a reboot waits for the manual target", () => {
        waitForManualReboot();

        expect(addFc()).toEqual(MANUAL);
        expect(devices().selected).toEqual(MANUAL);
    });

    // A refused retry inside the window sets the phase to FAILED until the next tick.
    it("keeps the manual selection between two failed retries of a reboot", () => {
        waitForManualReboot();
        getConnectionState().setPhase("FAILED");

        expect(addFc()).toEqual(MANUAL);
    });

    it("selects the added device once the manual link is closed", () => {
        useConnectionStore().connectedTo = null;

        expect(addFc()).toEqual(at("serial", "/dev/ttyACM0"));
    });
});

// Regression. On Linux the FC gives two ports quickly, because udev and ModemManager remove
// the CDC-ACM node and add it again. Only the second port stays in the list after the refresh.
// The addedDevice event of the first port put a dead path in the selection. Auto-connect then
// used that path and failed with "[WEBSERIAL] Device not found: serial_5".
describe("Discovery.selectActivePort — stale addedDevice suggestion", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    it("ignores a suggested device that is no longer in the refreshed lists", () => {
        const ghost = { path: "serial_5", displayName: "Betaflight STM Electronics" };
        const real = { path: "serial_6", displayName: "Betaflight STM Electronics" };
        // The refresh removed the first port. The list holds the second port only.
        devices().lists.serial = [real];

        const selected = Discovery.selectActivePort(listed("serial", ghost));

        expect(selected).not.toEqual(at("serial", "serial_5"));
        expect(devices().selected).toEqual(at("serial", "serial_6"));
    });

    it("still honours a suggested device that is present in the refreshed lists", () => {
        const real = { path: "serial_6", displayName: "Betaflight STM Electronics" };
        devices().lists.serial = [real];

        const selected = Discovery.selectActivePort(listed("serial", real));

        expect(selected).toEqual(at("serial", "serial_6"));
        expect(devices().selected).toEqual(at("serial", "serial_6"));
    });

    // Only the suggestion can select a device that neither the USB ids nor the AT32/CP210/SPR/STM
    // names recognise. The check on the suggestion must not apply that filter too.
    it("honours a present suggestion whose displayName does not match the device filter", () => {
        const odd = { path: "serial_7", displayName: "Betaflight VID:1234 PID:5678" };
        devices().lists.serial = [odd];

        const selected = Discovery.selectActivePort(listed("serial", odd));

        expect(selected).toEqual(at("serial", "serial_7"));
    });

    it("falls through to no selection when the only suggestion is a ghost", () => {
        devices().lists.serial = [];
        isExpertModeEnabled.mockReturnValue(false);

        const ghost = { path: "serial_5", displayName: "Betaflight STM" };
        const selected = Discovery.selectActivePort(listed("serial", ghost));

        expect(selected).toBeNull();
        expect(devices().selected).toBeNull();
    });
});

// With nothing suggested (the start-up scan, a refresh), only a recognised flight controller is
// selected. The vendor name in a Web Serial or Tauri port name does not say which MCU it is, so
// recognition goes by USB ids.
describe("Discovery.selectActivePort — recognising a flight controller", () => {
    beforeEach(() => {
        resetPortHandler();
        isExpertModeEnabled.mockReturnValue(false);
    });

    it.each([
        ["UM32", "Betaflight UnicMicro", 0x396a, 0x1000],
        ["APM32", "Betaflight Geehy Semiconductor", 0x314b, 0x5740],
        ["GD32", "Betaflight GDMicroelectronics", 0x28e9, 0x018a],
        ["X32", "Betaflight X-CORE LABS", 0x3997, 0x5740],
        ["RP2350", "Betaflight Raspberry Pi Pico", 0x2e8a, 0x0009],
    ])("selects the %s board found at start-up", (_mcu, displayName, vendorId, productId) => {
        devices().lists.serial = [{ path: "/dev/ttyACM0", displayName, vendorId, productId }];

        expect(Discovery.selectActivePort()).toEqual(at("serial", "/dev/ttyACM0"));
        expect(devices().selected).toEqual(at("serial", "/dev/ttyACM0"));
    });

    it("prefers the flight controller over a generic USB-UART bridge listed before it", () => {
        devices().lists.serial = [
            { path: "/dev/ttyUSB0", displayName: "Betaflight FTDI", vendorId: 0x0403, productId: 0x6001 },
            { path: "/dev/ttyACM0", displayName: "Betaflight UnicMicro", vendorId: 0x396a, productId: 0x1000 },
        ];

        expect(Discovery.selectActivePort()).toEqual(at("serial", "/dev/ttyACM0"));
    });

    it("leaves a generic USB-UART bridge for the user to pick", () => {
        devices().lists.serial = [
            { path: "/dev/ttyUSB0", displayName: "Betaflight FTDI", vendorId: 0x0403, productId: 0x6001 },
        ];

        expect(Discovery.selectActivePort()).toBeNull();
        expect(devices().selected).toBeNull();
    });

    it("still recognises a port by name where it carries no USB ids", () => {
        // A Bluetooth module has its own name and no USB ids.
        devices().lists.bluetooth = [
            { path: "bluetooth_1", displayName: "SPRacing BLE", vendorId: "unknown", productId: "1" },
        ];

        expect(Discovery.selectActivePort()).toEqual(at("bluetooth", "bluetooth_1"));
    });

    // A DFU device has USB ids, so it is recognised by them. Its product string need not hold a
    // filter name. The DFU list comes first, before a serial port of another board.
    it("selects a DFU device by its USB ids, before a serial port", () => {
        devices().lists.serial = [
            { path: "/dev/ttyACM0", displayName: "Betaflight STM32", vendorId: 0x0483, productId: 0x5740 },
        ];
        devices().lists.usb = [
            { path: "usb_1", displayName: "GD32 DFU Bootloader", vendorId: 0x28e9, productId: 0x0189 },
        ];

        expect(Discovery.selectActivePort()).toEqual(at("usb", "usb_1"));
    });

    it("does not recognise a port by name when its USB ids are not a flight controller's", () => {
        // Android names a port by its USB product string, which may contain a filter name.
        devices().lists.serial = [
            {
                path: "capacitor-1027:24577:1",
                displayName: "Betaflight STM32 UART",
                vendorId: 0x0403,
                productId: 0x6001,
            },
        ];

        expect(Discovery.selectActivePort()).toBeNull();
    });
});

// "Is this device still listed?" is asked of the list of the address's type, never read from a
// path prefix: each serial transport names its ports its own way.
describe("Discovery.isListedDevice", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    it("accepts every listed serial port, whatever the transport calls it", () => {
        devices().lists.serial = [
            { path: "serial_1", displayName: "Betaflight STM Electronics" },
            { path: "/dev/ttyACM0", displayName: "Betaflight STM Electronics" },
            { path: "COM8", displayName: "Betaflight STM Electronics" },
            { path: "capacitor-1155:22336:2002", displayName: "Betaflight STM32" },
        ];

        for (const path of ["serial_1", "/dev/ttyACM0", "COM8", "capacitor-1155:22336:2002"]) {
            expect(Discovery.isListedDevice(at("serial", path))).toBe(true);
        }
    });

    it("rejects an address not in its own list, manual, virtual and no selection", () => {
        devices().lists.serial = [{ path: "/dev/ttyACM0", displayName: "Betaflight STM Electronics" }];
        devices().lists.usb = [{ path: "usb_316B387E3331", displayName: "Betaflight DFU" }];

        expect(Discovery.isListedDevice(at("serial", "usb_316B387E3331"))).toBe(false);
        expect(Discovery.isListedDevice(at("serial", "/dev/ttyACM1"))).toBe(false);
        expect(Discovery.isListedDevice({ type: "manual" })).toBe(false);
        expect(Discovery.isListedDevice({ type: "virtual" })).toBe(false);
        expect(Discovery.isListedDevice(null)).toBe(false);
    });
});

// A rebooting device usually comes back under a NEW path — the browser mints a fresh
// SerialPort object — so "is it back?" cannot be a path comparison, and it must not degrade
// into "is anything back?" either.
describe("Discovery reboot-target identity", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    const fc = { path: "serial_6", displayName: "Betaflight STM Electronics", vendorId: 1155, productId: 22336 };
    const other = { path: "serial_2", displayName: "Betaflight CP210", vendorId: 4292, productId: 60000 };

    it("describes a listed device, and nothing for one that is not listed", () => {
        devices().lists.serial = [fc];

        expect(Discovery.describeDevice(at("serial", "serial_6"))).toEqual({
            path: "serial_6",
            vendorId: 1155,
            productId: 22336,
        });
        expect(Discovery.describeDevice(at("serial", "serial_99"))).toBeNull();
        // Nothing to recognise after a reboot: no USB ids, or not a device at all.
        expect(Discovery.describeDevice({ type: "manual" })).toBeNull();
        expect(Discovery.describeDevice(null)).toBeNull();
    });

    it("finds the device again under a new path, by make", () => {
        const target = { path: "serial_6", vendorId: 1155, productId: 22336 };
        devices().lists.serial = [other, { ...fc, path: "serial_13" }];

        expect(Discovery.findDescribedDevice(target)).toEqual(at("serial", "serial_13"));
    });

    it("does not match on absent USB ids — a port without them is not 'the same make'", () => {
        // SerialPortInfo has usbVendorId/usbProductId for USB ports only. Two platform-native
        // ports (built-in COM, Bluetooth SPP) both carry undefined, and undefined === undefined
        // would pair them up.
        const target = { path: "serial_6", vendorId: undefined, productId: undefined };
        devices().lists.serial = [{ path: "serial_1", displayName: "COM3" }];

        expect(Discovery.findDescribedDevice(target)).toBeUndefined();
    });

    it("does not mistake another device for it", () => {
        const target = { path: "serial_6", vendorId: 1155, productId: 22336 };
        devices().lists.serial = [other];

        expect(Discovery.findDescribedDevice(target)).toBeUndefined();
        expect(Discovery.findDescribedDevice(null)).toBeUndefined();
    });

    it("selectActivePort prefers the rebooted device over another that just appeared", () => {
        // The burst case: our FC comes back as serial_13 while an unrelated device is added
        // too. Without the preference the selection follows whichever event arrived last.
        devices().lists.serial = [other, { ...fc, path: "serial_13" }];
        getConnectionState().requestReboot(10000, {
            address: { type: "serial", id: "serial_6" },
            device: { path: "serial_6", vendorId: 1155, productId: 22336 },
        });

        const selected = Discovery.selectActivePort(listed("serial", other));

        expect(selected).toEqual(at("serial", "serial_13"));
    });

    it("is a preference, not a lock: an unrecognised return still gets selected", () => {
        // A board that comes back as something else (different USB descriptor) must not be
        // locked out — the normal rules still apply when the target is not found.
        devices().lists.serial = [other];
        getConnectionState().requestReboot(10000, {
            address: { type: "serial", id: "serial_6" },
            device: { path: "serial_6", vendorId: 1155, productId: 22336 },
        });

        expect(Discovery.selectActivePort(listed("serial", other))).toEqual(at("serial", "serial_2"));
    });
});

describe("Discovery show* options", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    // Toggling a development option changes which fallbacks the selection may use, so the
    // active device has to be re-evaluated. The store holds the options; Discovery watches
    // them from initialize().
    it.each(["showVirtualMode", "showManualMode", "showAllSerialDevices"] as const)(
        "re-evaluates the selection when %s changes",
        async (option) => {
            Discovery.initialize();
            await new Promise((resolve) => setTimeout(resolve, 0));
            const spy = vi.spyOn(Discovery, "selectActivePort");

            devices()[option] = true;
            await nextTick();

            expect(spy).toHaveBeenCalledTimes(1);
            spy.mockRestore();
        },
    );
});

// The connect menu reads the bridge list through a computed over the device store, so a
// refresh must invalidate that computed.
describe("device store reactivity", () => {
    beforeEach(() => {
        resetPortHandler();
    });

    it("invalidates a computed over the tcp list when a refresh finds a bridge", async () => {
        const tcpPorts = computed(() => devices().lists.tcp);
        expect(tcpPorts.value).toHaveLength(0);

        serial.getDevices.mockResolvedValue([
            { path: "tcp://10.1.1.208:5761", displayName: "betaflight-bridge-f8a260" },
        ]);
        await Discovery.updateDeviceList("tcp");

        expect(tcpPorts.value).toHaveLength(1);
        expect(devices().available("tcp")).toBe(true);
    });
});
