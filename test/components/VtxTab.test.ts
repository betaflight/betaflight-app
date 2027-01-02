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
import { nextTick } from "vue";
import UButton from "@nuxt/ui/components/Button.vue";
import VtxTab from "../../src/components/tabs/VtxTab.vue";
import PortPinSwap from "../../src/components/elements/PortPinSwap.vue";
import MSP from "../../src/js/msp";
import { hasUnsavedChanges } from "../../src/js/unsaved_changes";
import { useFlightControllerStore } from "../../src/stores/fc";

const steps: string[] = [];
const faults = { persist: false, write: false };

vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock("../../src/js/msp", () => ({ default: { promise: vi.fn(), send_cli_command: vi.fn() } }));
vi.mock("../../src/js/msp/MSPHelper", () => ({ mspHelper: { crunch: vi.fn() } }));
vi.mock("../../src/composables/useReboot", () => ({
    useReboot: () => ({
        saveToEeprom: async () => {
            if (faults.persist) {
                throw new Error("EEPROM write timed out");
            }
            steps.push("persist");
        },
        reboot: async () => steps.push("reboot"),
    }),
}));
vi.mock("../../src/composables/useInterval", () => ({ useInterval: () => ({ addInterval: vi.fn() }) }));
vi.mock("../../src/js/Analytics", () => ({ getTracking: () => null }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/localization", () => ({
    i18n: { getMessage: (key: string) => key, localizePage: vi.fn() },
}));

const pins: Record<string, string> = {};

function reply(command: string): string[] {
    if (command === "get vtx_uart") {
        return ["vtx_uart = UART1"];
    }
    if (command === "resource") {
        return Object.entries(pins).map(([type, pin]) => `resource ${type} 1 ${pin}`);
    }
    const [verb, type, , pin] = command.split(" ");
    if (verb !== "resource") {
        return command.startsWith("get ") ? ["###ERROR###"] : [];
    }
    if (pin && !faults.write) {
        pins[type] = pin;
        steps.push(command);
        return [];
    }
    return [];
}

describe("VtxTab port pin swap", () => {
    beforeEach(() => {
        steps.length = 0;
        Object.assign(faults, { persist: false, write: false });
        Object.assign(pins, { SERIAL_TX: "A09", SERIAL_RX: "A10" });
        setActivePinia(createPinia());
        const fcStore = useFlightControllerStore();
        fcStore.config.apiVersion = "1.49.0";
        fcStore.config.flightControllerVersion = "4.6.0";
        fcStore.config.targetName = "STM32H743";
        fcStore.serialConfig.ports = [{ identifier: 51 }] as typeof fcStore.serialConfig.ports;
        fcStore.serialConfig.pins = { UART1: { tx: "A09", rx: "A10", swapped: false, wantSwapped: false } };
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
        vi.mocked(MSP.send_cli_command).mockImplementation((command, callback) => callback?.(reply(command), null));
    });

    async function mountTab() {
        const wrapper = shallowMount(VtxTab, {
            global: { renderStubDefaultSlot: true, mocks: { $t: (key: string) => key } },
        });
        await flushPromises();
        const vm = wrapper.vm as unknown as { handleSave: () => Promise<boolean> };
        const save = () => wrapper.findAllComponents(UButton).at(-1)!;
        return { wrapper, vm, save };
    }

    it("reboots after the EEPROM write when a swap was saved", async () => {
        const { wrapper, vm, save } = await mountTab();
        wrapper.findComponent(PortPinSwap).props("pinSwap").value = true;
        await nextTick();
        expect(save().props()).toMatchObject({ label: "saveAndReboot", disabled: false });

        await vm.handleSave();

        expect(steps).toEqual(["resource SERIAL_TX 1 A10", "resource SERIAL_RX 1 A09", "persist", "reboot"]);
        wrapper.unmount();
    });

    it("does not reboot for a save without a swap", async () => {
        const { wrapper, vm, save } = await mountTab();
        expect(save().props("label")).toBe("save");

        await vm.handleSave();

        expect(steps).toEqual(["persist"]);
        wrapper.unmount();
    });

    it("still reboots when the retry follows a failed EEPROM write", async () => {
        const { wrapper, vm, save } = await mountTab();
        vi.spyOn(console, "error").mockImplementation(() => {});
        wrapper.findComponent(PortPinSwap).props("pinSwap").value = true;
        faults.persist = true;

        await vm.handleSave();

        expect(save().props()).toMatchObject({ label: "saveAndReboot", disabled: false });
        faults.persist = false;
        steps.length = 0;
        await vm.handleSave();

        expect(steps).toEqual(["persist", "reboot"]);
        wrapper.unmount();
    });

    it("warns about an unsaved swap when the user leaves", async () => {
        const { wrapper } = await mountTab();
        expect(hasUnsavedChanges()).toBe(false);

        wrapper.findComponent(PortPinSwap).props("pinSwap").value = true;

        expect(hasUnsavedChanges()).toBe(true);
        wrapper.unmount();
    });

    it("does not persist when the pin write is refused", async () => {
        const { wrapper, vm } = await mountTab();
        vi.spyOn(console, "error").mockImplementation(() => {});
        wrapper.findComponent(PortPinSwap).props("pinSwap").value = true;
        faults.write = true;

        await expect(vm.handleSave()).resolves.toBe(false);

        expect(steps).toEqual([]);
        wrapper.unmount();
    });

    it("shows no switch while the port follows the OSD port", async () => {
        vi.mocked(MSP.send_cli_command).mockImplementation((command, callback) => {
            const replies: Record<string, string> = {
                "get vtx_uart": "vtx_uart = NONE",
                "get vtx_type": "vtx_type = MSP",
                "get osd_uart": "osd_uart = UART1",
            };
            callback?.(replies[command] ? [replies[command]] : reply(command), null);
        });
        const { wrapper } = await mountTab();

        expect(wrapper.findComponent(PortPinSwap).props("pinSwap").visible).toBe(false);
        wrapper.unmount();
    });
});
