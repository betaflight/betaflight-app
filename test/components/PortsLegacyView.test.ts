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
import { flushPromises, shallowMount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { type ComponentPublicInstance, type MaybeRefOrGetter, ref, toValue } from "vue";
import UButton from "@nuxt/ui/components/Button.vue";
import USwitch from "@nuxt/ui/components/Switch.vue";
import PortsLegacyView from "../../src/components/tabs/ports/PortsLegacyView.vue";
import PortPinSwap from "../../src/components/elements/PortPinSwap.vue";
import MSP from "../../src/js/msp";
import MSPCodes from "../../src/js/msp/MSPCodes";
import { mspHelper } from "../../src/js/msp/MSPHelper";
import { hasUnsavedChanges } from "../../src/js/unsaved_changes";
import { useConnectionStore } from "../../src/stores/connection";
import { useFlightControllerStore } from "../../src/stores/fc";

const { desktop } = vi.hoisted(() => ({ desktop: { value: true } }));
vi.mock("@vueuse/core", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@vueuse/core")>()),
    useMediaQuery: (query: MaybeRefOrGetter<string>) => {
        toValue(query);
        return ref(desktop.value);
    },
}));

const steps: string[] = [];
const faults = { refuse: "", eeprom: false };

vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../src/js/msp", () => ({ default: { promise: vi.fn(), send_cli_command: vi.fn() } }));
vi.mock("../../src/js/msp/MSPHelper", () => ({ mspHelper: { crunch: vi.fn(), loadSerialConfig: vi.fn() } }));
vi.mock("../../src/composables/useReboot", () => ({
    useReboot: () => ({
        saveAndReboot: async () => {
            if (faults.eeprom) {
                throw new Error("EEPROM");
            }
            steps.push("eeprom", "reboot");
        },
    }),
}));
vi.mock("../../src/js/Analytics", () => ({ getTracking: () => null }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

const pins: Record<string, string> = {};

// A small model of the CLI: `resource` prints and sets the pins the test holds.
function reply(command: string): string[] {
    steps.push(command);
    if (command === "resource") {
        return Object.entries(pins).map(([name, pin]) => `resource ${name} ${pin}`);
    }
    const [verb, type, index, pin] = command.split(" ");
    if (verb === "resource" && pin && !(faults.refuse && command.startsWith(faults.refuse))) {
        pins[`${type} ${index}`] = pin;
    }
    return [];
}

describe("PortsLegacyView port pin swap", () => {
    let fcStore: ReturnType<typeof useFlightControllerStore>;

    beforeEach(() => {
        steps.length = 0;
        faults.refuse = "";
        faults.eeprom = false;
        desktop.value = true;
        Object.keys(pins).forEach((name) => delete pins[name]);
        Object.assign(pins, {
            "SERIAL_TX 1": "A09",
            "SERIAL_RX 1": "A10",
            "SERIAL_TX 2": "A02",
            "SERIAL_RX 2": "A03",
        });
        vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
        setActivePinia(createPinia());
        fcStore = useFlightControllerStore();
        fcStore.config.apiVersion = "1.46.0";
        fcStore.config.flightControllerVersion = "4.5.4";
        fcStore.config.targetName = "AT32F435G";
        fcStore.features.features = {
            enable: vi.fn(),
            disable: vi.fn(),
        } as unknown as typeof fcStore.features.features;
        // USB VCP, UART1, UART2 and soft serial 1
        fcStore.serialConfig.ports = [20, 0, 1, 30].map((identifier) => ({
            identifier,
            functions: identifier === 20 ? ["MSP"] : [],
            msp_baudrate: "115200",
            gps_baudrate: "57600",
            telemetry_baudrate: "AUTO",
            blackbox_baudrate: "115200",
        }));
        vi.mocked(mspHelper.loadSerialConfig).mockImplementation((callback) => callback?.());
        vi.mocked(MSP.promise).mockImplementation((code) => {
            if (code === MSPCodes.MSP2_COMMON_SET_SERIAL_CONFIG) {
                steps.push("serial");
            }
            if (code === MSPCodes.MSP_SET_FEATURE_CONFIG) {
                steps.push("features");
            }
            return Promise.resolve(undefined);
        });
        vi.mocked(MSP.send_cli_command).mockReset();
        vi.mocked(MSP.send_cli_command).mockImplementation((command, callback) => callback?.(reply(command), null));
    });

    async function mountView() {
        const wrapper = shallowMount(PortsLegacyView, {
            global: {
                renderStubDefaultSlot: true,
                stubs: { PortPinSwap: false, SettingRow: false },
                mocks: { $t: (key: string) => key },
            },
        });
        await flushPromises();
        const switches = () =>
            wrapper
                .findAllComponents<ComponentPublicInstance>(USwitch)
                .filter((toggle) => String(toggle.attributes("aria-label")).startsWith("portsPinSwap"));
        const save = () => wrapper.findAllComponents<ComponentPublicInstance>(UButton).at(-1)!;
        return { wrapper, switches, save };
    }

    async function swapFirst(view: Awaited<ReturnType<typeof mountView>>) {
        view.switches()[0].vm.$emit("update:modelValue", true);
        await flushPromises();
        steps.length = 0;
    }

    const savePorts = async (view: Awaited<ReturnType<typeof mountView>>) => {
        view.save().vm.$emit("click");
        await flushPromises();
    };

    it("shows a column with a switch for each UART and none for VCP or soft serial", async () => {
        const view = await mountView();

        expect(view.wrapper.html()).toContain("portsPinSwap");
        expect(view.switches().map((toggle) => toggle.attributes("aria-label"))).toEqual([
            "portsPinSwap UART1",
            "portsPinSwap UART2",
        ]);
        view.wrapper.unmount();
    });

    it("shows the switch in the card of each UART on the narrow layout", async () => {
        desktop.value = false;
        const view = await mountView();

        expect(view.switches()).toHaveLength(2);
        expect(view.wrapper.findAllComponents(PortPinSwap)).toHaveLength(4);
        view.wrapper.unmount();
    });

    it("is dirty after a swap alone, and drops the choice when the tab is left", async () => {
        const view = await mountView();
        expect(view.save().props()).toMatchObject({ disabled: true });

        await swapFirst(view);

        expect(view.save().props()).toMatchObject({ disabled: false });
        expect(hasUnsavedChanges()).toBe(true);
        view.wrapper.unmount();
        expect(fcStore.serialConfig.pins?.UART1.wantSwapped).toBe(false);
    });

    it("writes the ports, the features, the pins, then the EEPROM, and reboots", async () => {
        const view = await mountView();
        await swapFirst(view);

        await savePorts(view);

        expect(steps).toEqual([
            "serial",
            "features",
            "resource SERIAL_TX 1 A10",
            "resource SERIAL_RX 1 A09",
            "resource",
            "eeprom",
            "reboot",
        ]);
        view.wrapper.unmount();
    });

    it("stops before the EEPROM write and stays dirty when a pin is refused", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const view = await mountView();
        await swapFirst(view);
        faults.refuse = "resource SERIAL_RX 1 A09";

        await savePorts(view);

        expect(steps).not.toContain("eeprom");
        expect(pins["SERIAL_TX 1"]).toBe("A09");
        expect(view.save().props()).toMatchObject({ disabled: false });
        view.wrapper.unmount();
    });

    it("never persists half a swap after a failed write-back", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const view = await mountView();
        await swapFirst(view);
        faults.refuse = "resource SERIAL_RX 1";
        pins["SERIAL_RX 1"] = "B07";

        await savePorts(view);
        steps.length = 0;
        await savePorts(view);

        expect(steps).toEqual([]);
        view.wrapper.unmount();
    });

    it("stays dirty when a written swap is turned off after the EEPROM write failed", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const view = await mountView();
        await swapFirst(view);
        faults.eeprom = true;
        await savePorts(view);

        view.switches()[0].vm.$emit("update:modelValue", false);
        await flushPromises();

        expect(pins["SERIAL_TX 1"]).toBe("A10");
        expect(view.save().props()).toMatchObject({ disabled: false });
        view.wrapper.unmount();
    });

    it("leaves no pending choice when the tab is left during the save and a later port is refused", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const view = await mountView();
        view.switches()[1].vm.$emit("update:modelValue", true);
        await swapFirst(view);
        faults.refuse = "resource SERIAL_RX 2 A02";
        vi.mocked(MSP.send_cli_command).mockImplementation((command, callback) => {
            if (command === "resource SERIAL_TX 1 A10") {
                view.wrapper.unmount();
            }
            callback?.(reply(command), null);
        });

        await savePorts(view);

        expect(pins).toMatchObject({ "SERIAL_TX 1": "A10", "SERIAL_TX 2": "A02" });
        expect(fcStore.serialConfig.pins?.UART2.wantSwapped).toBe(false);
    });

    it("prints a reason once, with the names of its ports", async () => {
        fcStore.config.targetName = "STM32F405";
        const view = await mountView();

        expect(view.wrapper.text().split("portsPinSwapUnsupported")).toHaveLength(2);
        expect(view.wrapper.text()).toContain("UART1, UART2: portsPinSwapUnsupported");
        expect(view.switches()[0].props()).toMatchObject({ disabled: true });
        view.wrapper.unmount();
    });

    it.each([
        ["firmware 4.5.3", () => (fcStore.config.flightControllerVersion = "4.5.3")],
        ["virtual mode", () => (useConnectionStore().virtualMode = true)],
    ])("shows no column and sends no CLI command on %s", async (_name, arrange) => {
        arrange();
        const view = await mountView();

        expect(view.wrapper.html()).not.toContain("portsPinSwap");
        expect(view.wrapper.html()).toContain("portsIdentifier");
        expect(MSP.send_cli_command).not.toHaveBeenCalled();
        view.wrapper.unmount();
    });
});
