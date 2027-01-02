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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { useFlightControllerStore } from "../../src/stores/fc";
import { useConnectionStore } from "../../src/stores/connection";
import MSP from "../../src/js/msp";
import MSPCodes from "../../src/js/msp/MSPCodes";
import { API_VERSION_1_49 } from "../../src/js/data_storage";
import { mspHelper } from "../../src/js/msp/MSPHelper";
import { useOsdStore } from "../../src/stores/osd";
import { useReboot } from "../../src/composables/useReboot";
import { useFeaturePort } from "../../src/composables/ports/useFeaturePort";
import { canSwapPins, loadPortPins, parsePortPins } from "../../src/composables/ports/usePortPins";

vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

const { cliSend } = vi.hoisted(() => ({ cliSend: vi.fn() }));
vi.mock("../../src/composables/useMspCliSession", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../src/composables/useMspCliSession")>()),
    send: cliSend,
}));

describe("parsePortPins", () => {
    const defaults = ["#resource SERIAL_TX 1 A09", "#resource SERIAL_RX 1 A10"];

    it("reads a port at its defaults as not swapped", () => {
        expect(parsePortPins(["resource SERIAL_TX 1 A09", "resource SERIAL_RX 1 A10"], [])).toEqual({
            UART1: { tx: "A09", rx: "A10", swapped: false, wantSwapped: false },
        });
    });

    it("reads exchanged pins as swapped, against the defaults of the diff", () => {
        const pins = parsePortPins(
            ["resource SERIAL_TX 1 A10", "resource SERIAL_RX 1 A09"],
            [...defaults, "resource SERIAL_TX 1 A10", "resource SERIAL_RX 1 A09"],
        );

        expect(pins.UART1).toEqual({ tx: "A09", rx: "A10", swapped: true, wantSwapped: true });
    });

    it("reads other pins as remapped by hand", () => {
        const pins = parsePortPins(["resource SERIAL_TX 1 B06", "resource SERIAL_RX 1 A10"], defaults);

        expect(pins.UART1.swapped).toBeNull();
    });

    it("reads a freed pin as remapped by hand", () => {
        const pins = parsePortPins(["resource SERIAL_RX 1 A10"], [...defaults, "resource SERIAL_TX 1 NONE"]);

        expect(pins.UART1.swapped).toBeNull();
    });

    it("leaves out a port whose board default lacks a pin", () => {
        expect(parsePortPins(["resource SERIAL_TX 4 A00"], [])).toEqual({});
        expect(
            parsePortPins(["resource SERIAL_TX 4 A00", "resource SERIAL_RX 4 A01"], ["#resource SERIAL_RX 4 NONE"]),
        ).toEqual({});
    });

    it("keeps UART and LPUART of the same number apart, and ignores other resources", () => {
        const pins = parsePortPins(
            [
                "resource SERIAL_TX 1 A09",
                "resource SERIAL_RX 1 A10",
                "resource LPUART_TX 1 B03",
                "resource LPUART_RX 1 B04",
                "resource SOFTSERIAL_TX 1 B05",
                "resource PIOUART_TX 1 B07",
                "resource MOTOR 1 C06",
            ],
            [],
        );

        expect(Object.keys(pins)).toEqual(["UART1", "LPUART1"]);
        expect(pins.LPUART1).toMatchObject({ tx: "B03", rx: "B04" });
    });
});

describe("canSwapPins", () => {
    it.each([
        "STM32F722xx",
        "STM32F7X2",
        "STM32H743",
        "STM32G47X",
        "STM32H563",
        "STM32C591",
        "STM32N657",
        "AT32F435G",
        "X32M7B",
    ])("%s can swap", (mcu) => expect(canSwapPins(mcu)).toBe(true));

    it.each(["STM32F405xx", "STM32F411xE", "GD32H757VM", "GD32F460", "APM32F405", ""])("%s cannot swap", (mcu) =>
        expect(canSwapPins(mcu)).toBe(false),
    );
});

describe("port pin swap", () => {
    let fcStore: ReturnType<typeof useFlightControllerStore>;
    let pins: Record<string, string>;
    let refused: (command: string) => string[] | undefined;

    // A small model of the CLI: `resource` prints and sets the pins the test holds.
    function reply(command: string): string[] {
        const override = refused(command);
        if (override) {
            return override;
        }
        if (command === "resource") {
            return Object.entries(pins).map(([name, pin]) => `resource ${name} ${pin}`);
        }
        if (command === "diff hardware defaults") {
            return [];
        }
        const [verb, type, index, pin] = command.split(" ");
        if (verb === "resource" && pin) {
            pins[`${type} ${index}`] = pin;
            return ["Resource is set"];
        }
        if (command.startsWith("get ")) {
            return [`${command.slice(4)} = UART1`];
        }
        return [];
    }

    const sent = () => cliSend.mock.calls.map((call) => call[0] as string);
    const pinCommands = () => sent().filter((command) => command.startsWith("resource "));

    function feature(setting: string) {
        return effectScope().run(() => useFeaturePort({ setting }))!;
    }

    beforeEach(() => {
        vi.restoreAllMocks();
        setActivePinia(createPinia());
        fcStore = useFlightControllerStore();
        fcStore.resetState();
        fcStore.config.apiVersion = API_VERSION_1_49;
        fcStore.config.flightControllerVersion = "4.6.0";
        fcStore.serialConfig.ports = [{ identifier: 51 }, { identifier: 52 }] as typeof fcStore.serialConfig.ports;
        fcStore.config.targetName = "STM32H743";
        pins = { "SERIAL_TX 1": "A09", "SERIAL_RX 1": "A10", "SERIAL_TX 2": "A02", "SERIAL_RX 2": "A03" };
        refused = () => undefined;
        cliSend.mockReset();
        cliSend.mockImplementation((command: string) => Promise.resolve(reply(command)));
        vi.spyOn(MSP, "promise").mockResolvedValue(undefined);
    });

    it("stores nothing after a transport error, so the next load reads again", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        cliSend.mockRejectedValueOnce(new Error("Timed out"));

        await expect(loadPortPins()).resolves.toBeUndefined();
        expect(fcStore.serialConfig.pins).toBeUndefined();

        await loadPortPins();
        expect(fcStore.serialConfig.pins?.UART1).toBeDefined();
    });

    it("stores nothing after a CLI error line", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        refused = (command) => (command === "diff hardware defaults" ? ["###ERROR IN diff###"] : undefined);

        await loadPortPins();

        expect(fcStore.serialConfig.pins).toBeUndefined();
    });

    it("gives both reads a long timeout and reads only once", async () => {
        await loadPortPins();
        await loadPortPins();

        expect(cliSend.mock.calls).toEqual([
            ["resource", { timeoutMs: 10000 }],
            ["diff hardware defaults", { timeoutMs: 10000 }],
        ]);
    });

    it("stores the pins on the connection that asked for them", async () => {
        const asked = fcStore.serialConfig;
        const loading = loadPortPins();
        fcStore.serialConfig = { ports: [] } as unknown as typeof fcStore.serialConfig;
        await loading;

        expect(fcStore.serialConfig.pins).toBeUndefined();
        expect(asked.pins?.UART1).toBeDefined();
    });

    it("takes the MCU name from the board info and sends no MCU info request", async () => {
        const port = feature("rx_uart");
        await port.load();

        expect(port.pinSwap.visible).toBe(true);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP2_MCU_INFO);
    });

    it("shows no switch when the MCU name is unknown", async () => {
        fcStore.config.targetName = "";
        const port = feature("rx_uart");
        await port.load();

        expect(port.pinSwap.visible).toBe(false);
    });

    it.each([
        ["firmware without MSP CLI", () => (fcStore.config.flightControllerVersion = "4.5.3")],
        ["virtual mode", () => (useConnectionStore().virtualMode = true)],
    ])("reads nothing on %s", async (_name, arrange) => {
        arrange();

        await loadPortPins();

        expect(cliSend).not.toHaveBeenCalled();
        expect(fcStore.serialConfig.pins).toBeUndefined();
    });

    it("swaps and restores with absolute pins", async () => {
        const port = feature("rx_uart");
        await port.load();

        expect(port.pinSwap).toMatchObject({ visible: true, value: false, disabled: false, reason: "" });

        port.pinSwap.value = true;
        expect(port.changed.value).toBe(true);
        cliSend.mockClear();
        await port.write();

        expect(sent()).toEqual(["resource SERIAL_TX 1 A10", "resource SERIAL_RX 1 A09", "resource"]);
        expect(port.pinSwap.value).toBe(true);

        port.pinSwap.value = false;
        cliSend.mockClear();
        await port.write();

        expect(sent().slice(0, 2)).toEqual(["resource SERIAL_TX 1 A09", "resource SERIAL_RX 1 A10"]);
    });

    it.each([
        ["shared save", () => useReboot().saveToEeprom()],
        ["OSD save", () => useOsdStore().saveAllConfig()],
    ])("stays changed until the EEPROM holds the swap: %s", async (_name, persist) => {
        vi.spyOn(mspHelper, "disableArming").mockImplementation(() => {});
        const port = feature("esc_sensor_uart");
        await port.load();
        port.pinSwap.value = true;
        await port.write();

        vi.mocked(MSP.promise).mockRejectedValue(new Error("EEPROM"));
        await expect(persist()).rejects.toThrow("EEPROM");
        expect(port.changed.value).toBe(true);

        vi.mocked(MSP.promise).mockResolvedValue(undefined);
        cliSend.mockClear();
        await port.write();
        expect(pinCommands()).toEqual([]);
        await persist();
        expect(port.changed.value).toBe(false);
    });

    it("never sends a resource command without a pin", async () => {
        const port = feature("rx_uart");
        await port.load();
        port.pinSwap.value = true;
        await port.write();

        expect(sent().filter((command) => /^resource \S+ \d+$/.test(command))).toEqual([]);
    });

    it("writes the previous pins back when the second command is refused", async () => {
        const port = feature("rx_uart");
        await port.load();
        port.pinSwap.value = true;
        refused = (command) => (command === "resource SERIAL_RX 1 A09" ? ["###ERROR IN resource###"] : undefined);

        await expect(port.write()).rejects.toThrow("SERIAL_RX");

        expect(pins["SERIAL_TX 1"]).toBe("A09");
        expect(pins["SERIAL_RX 1"]).toBe("A10");
        expect(port.changed.value).toBe(true);
    });

    it("blocks every later port save when the write-back fails too", async () => {
        const port = feature("rx_uart");
        await port.load();
        port.pinSwap.value = true;
        // A build without the command refuses the write-back too.
        refused = (command) => (command.startsWith("resource") ? [`ERR_CMD_NA: ${command}`] : undefined);

        await expect(port.write()).rejects.toMatchObject({
            message: expect.stringContaining("ERR_CMD_NA"),
            saveFailureMessage: "portsPinSwapRestoreFailed",
        });

        // The FC can hold half a swap now, and the caller persists after write().
        refused = () => undefined;
        const other = feature("gps_uart");
        await other.load();
        cliSend.mockClear();
        for (const { write } of [port, other]) {
            await expect(write()).rejects.toMatchObject({ saveFailureMessage: "portsPinSwapRestoreFailed" });
        }
        expect(cliSend).not.toHaveBeenCalled();
        expect(other.pinSwap.visible).toBe(false);
    });

    it("writes the pins once for two features on one port", async () => {
        const first = feature("rx_uart");
        const second = feature("gps_uart");
        await first.load();
        await second.load();

        first.pinSwap.value = true;
        expect(second.pinSwap.value).toBe(true);

        cliSend.mockClear();
        await first.write();
        await second.write();

        expect(pinCommands()).toHaveLength(2);
    });

    it("writes nothing for a port the user has left", async () => {
        const port = feature("rx_uart");
        await port.load();
        port.pinSwap.value = true;

        port.selectedIdentifier.value = 52;
        expect(port.pinSwap).toMatchObject({ value: false, changed: false });
        cliSend.mockClear();
        await port.write();

        expect(pinCommands()).toEqual([]);
    });

    it("drops an abandoned choice when the tab is left", async () => {
        const tab = effectScope();
        const port = tab.run(() => useFeaturePort({ setting: "rx_uart" }))!;
        await port.load();
        port.pinSwap.value = true;

        tab.stop();

        expect(fcStore.serialConfig.pins?.UART1.wantSwapped).toBe(false);
    });

    it("leaves no pending choice when the tab is left during the write", async () => {
        const tab = effectScope();
        const gps = tab.run(() => useFeaturePort({ setting: "gps_uart" }))!;
        await gps.load();
        gps.pinSwap.value = true;
        refused = (command) => {
            if (command === "resource SERIAL_TX 1 A10") {
                tab.stop();
            }
            return undefined;
        };

        await gps.write();

        expect(fcStore.serialConfig.pins?.UART1).toMatchObject({ swapped: true, wantSwapped: true });
    });

    it("keeps a pending choice when another feature loads", async () => {
        const port = feature("rx_uart");
        await port.load();
        port.pinSwap.value = true;

        await feature("gps_uart").load();

        expect(port.pinSwap.value).toBe(true);
    });

    it("locks a port remapped by hand", async () => {
        pins["SERIAL_TX 1"] = "B06";
        refused = (command) => (command === "diff hardware defaults" ? ["#resource SERIAL_TX 1 A09"] : undefined);
        const port = feature("rx_uart");
        await port.load();

        expect(port.pinSwap).toMatchObject({ visible: true, disabled: true, reason: "portsPinSwapCustom" });
    });

    it("locks the switch on an MCU without pin swap, except to turn a swap off", async () => {
        fcStore.config.targetName = "STM32F405";
        const port = feature("rx_uart");
        await port.load();

        expect(port.pinSwap).toMatchObject({ disabled: true, reason: "portsPinSwapUnsupported" });

        fcStore.serialConfig.pins = undefined;
        [pins["SERIAL_TX 1"], pins["SERIAL_RX 1"]] = ["A10", "A09"];
        refused = (command) =>
            command === "diff hardware defaults"
                ? ["#resource SERIAL_TX 1 A09", "#resource SERIAL_RX 1 A10"]
                : undefined;
        await port.load();

        expect(port.pinSwap).toMatchObject({
            value: true,
            disabled: false,
            reason: "portsPinSwapUnsupportedSwapped",
        });

        port.pinSwap.value = false;
        await port.write();

        expect(port.pinSwap).toMatchObject({ value: false, disabled: true, reason: "portsPinSwapUnsupported" });
    });
});
