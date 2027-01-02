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
import { flushPromises, shallowMount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import UButton from "@nuxt/ui/components/Button.vue";
import ReceiverTab from "../../src/components/tabs/ReceiverTab.vue";
import PortPinSwap from "../../src/components/elements/PortPinSwap.vue";
import * as timers from "../../src/js/timers";
import MSP from "../../src/js/msp";
import MSPCodes from "../../src/js/msp/MSPCodes";
import { mspHelper } from "../../src/js/msp/MSPHelper";
import { useConnectionStore } from "../../src/stores/connection";
import { useFlightControllerStore } from "../../src/stores/fc";
import { useNavigationStore } from "../../src/stores/navigation";

const saveToEeprom = vi.fn();
const reboot = vi.fn();

vi.mock("../../src/js/timers", () => ({ addInterval: vi.fn(), removeInterval: vi.fn() }));
vi.mock("../../src/js/msp", () => ({
    default: { promise: vi.fn(), send_message: vi.fn(), send_cli_command: vi.fn() },
}));
vi.mock("../../src/js/msp/MSPHelper", () => ({ mspHelper: { crunch: vi.fn(), setRawRx: vi.fn() } }));
// saveAndReboot stands in for the composable: the save, then the reboot.
vi.mock("../../src/composables/useReboot", () => ({
    useReboot: () => ({
        saveToEeprom,
        saveAndReboot: async () => {
            await saveToEeprom();
            reboot();
        },
    }),
}));
vi.mock("../../src/js/model", () => ({ default: vi.fn() }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

type ReceiverVm = {
    refreshRate: number;
    saveConfig: (withReboot?: boolean) => Promise<void>;
    sendBind: () => void;
    openSticksWindow: () => void;
};

function mountTab() {
    return shallowMount(ReceiverTab, {
        global: {
            renderStubDefaultSlot: true,
            mocks: { $t: (key: string) => key },
        },
    });
}

const plotPull = () =>
    vi
        .mocked(timers.addInterval)
        .mock.calls.filter(([name]) => name === "receiver_pull")
        .at(-1)!;

describe("Receiver MSP wiring", () => {
    let wrapper: ReturnType<typeof mountTab>;
    let vm: ReceiverVm;

    const mountLoaded = async () => {
        wrapper = mountTab();
        vm = wrapper.vm as unknown as ReceiverVm;
        await flushPromises();
    };

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        useNavigationStore().activeTab = "receiver";
        localStorage.clear();
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
        vi.mocked(mspHelper.crunch).mockReturnValue([]);
        saveToEeprom.mockResolvedValue(undefined);
    });

    afterEach(() => {
        wrapper.unmount();
    });

    it("loads the configuration and starts both RC polls on mount", async () => {
        await mountLoaded();

        expect(vi.mocked(MSP.promise).mock.calls[0]).toEqual([MSPCodes.MSP_FEATURE_CONFIG]);
        expect(timers.addInterval).toHaveBeenCalledWith(
            "receiver_pull_for_model_preview",
            expect.any(Function),
            33,
            false,
        );
        expect(timers.addInterval).toHaveBeenCalledWith("receiver_pull", expect.any(Function), 50, true);
    });

    it("starts the plot poll at the stored refresh rate", async () => {
        localStorage.setItem("rx_refresh_rate", JSON.stringify({ rx_refresh_rate: 120 }));
        await mountLoaded();

        expect(plotPull()[2]).toBe(120);
    });

    it("draws each plot RC reply and restarts the poll at a new refresh rate", async () => {
        await mountLoaded();
        Object.assign(useFlightControllerStore().rc, { active_channels: 4, channels: [1500, 1500, 1000, 1500] });
        plotPull()[1]();
        const [code, , , onRcData] = vi.mocked(MSP.send_message).mock.calls.at(-1)!;
        expect(code).toBe(MSPCodes.MSP_RC);

        (onRcData as () => void)();
        expect(wrapper.findAll("g.data path").length).toBeGreaterThan(0);

        vm.refreshRate = 100;
        await nextTick();
        expect(timers.removeInterval).toHaveBeenCalledWith("receiver_pull");
        expect(plotPull()[2]).toBe(100);
        plotPull()[1]();
        expect(vi.mocked(MSP.send_message).mock.calls.at(-1)![3]).toBe(onRcData);
    });

    it.each([false, true])(
        "saves the settings, then the feature mask, then persists (reboot: %s)",
        async (withReboot) => {
            await mountLoaded();
            const steps: Array<number | string> = [];
            vi.mocked(MSP.promise).mockImplementation(async (code) => {
                steps.push(code ?? "no code");
            });
            saveToEeprom.mockImplementation(async () => {
                steps.push("persist");
            });
            reboot.mockImplementation(() => {
                steps.push("reboot");
            });

            await vm.saveConfig(withReboot);

            expect(steps).toEqual([
                MSPCodes.MSP_SET_RX_MAP,
                MSPCodes.MSP_SET_RSSI_CONFIG,
                MSPCodes.MSP_SET_RC_DEADBAND,
                MSPCodes.MSP_SET_RX_CONFIG,
                MSPCodes.MSP_SET_FEATURE_CONFIG,
                "persist",
                ...(withReboot ? ["reboot"] : []),
            ]);
        },
    );

    it("persists only once the feature mask write is acknowledged", async () => {
        await mountLoaded();
        let release!: () => void;
        vi.mocked(MSP.promise).mockImplementation((code) =>
            code === MSPCodes.MSP_SET_FEATURE_CONFIG
                ? new Promise((resolve) => (release = () => resolve(undefined)))
                : Promise.resolve(undefined),
        );

        const saving = vm.saveConfig(false);
        await flushPromises();
        expect(saveToEeprom).not.toHaveBeenCalled();

        release();
        await saving;
        expect(saveToEeprom).toHaveBeenCalledOnce();
    });

    it.each(["rx_uart", "rcdevice_uart", "telemetry_1_uart"])(
        "enables save and reboot when %s is swapped",
        async (setting) => {
            const fcStore = useFlightControllerStore();
            fcStore.config.apiVersion = "1.49.0";
            fcStore.config.flightControllerVersion = "4.6.0";
            fcStore.config.targetName = "STM32H743";
            fcStore.serialConfig.ports = [{ identifier: 51 }] as typeof fcStore.serialConfig.ports;
            fcStore.serialConfig.pins = { UART1: { tx: "A09", rx: "A10", swapped: false, wantSwapped: false } };
            vi.mocked(MSP.send_cli_command).mockImplementation((command, callback) => {
                if (command === `get ${setting}`) {
                    callback?.([`${setting} = UART1`], null);
                } else {
                    callback?.(command.startsWith("get ") ? ["###ERROR###"] : [], null);
                }
            });
            fcStore.features.features = {
                isEnabled: (name: string) => name === "RX_SERIAL",
                getFeatures: () => [],
            } as unknown as typeof fcStore.features.features;
            await mountLoaded();
            const save = () => wrapper.findAllComponents(UButton).at(-1)!;
            expect(save().props()).toMatchObject({ label: "save", disabled: true });

            const swap = wrapper.findAllComponents(PortPinSwap).find((row) => row.props("pinSwap").visible)!;
            swap.props("pinSwap").value = true;
            swap.vm.$emit("change");
            await nextTick();

            expect(save().props()).toMatchObject({ label: "saveAndReboot", disabled: false });
        },
    );

    it("drops a pending swap on Refresh", async () => {
        const fcStore = useFlightControllerStore();
        fcStore.serialConfig.pins = { UART1: { tx: "A09", rx: "A10", swapped: false, wantSwapped: false } };
        await mountLoaded();
        fcStore.serialConfig.pins.UART1.wantSwapped = true;

        wrapper
            .findAllComponents(UButton)
            .find((button) => button.props("label") === "refresh")!
            .vm.$emit("click", new MouseEvent("click"));
        await flushPromises();

        expect(fcStore.serialConfig.pins.UART1.wantSwapped).toBe(false);
    });

    it("sends the bind command", async () => {
        await mountLoaded();
        vm.sendBind();

        expect(MSP.send_message).toHaveBeenCalledWith(MSPCodes.MSP2_BETAFLIGHT_BIND);
    });

    it("forwards stick window channels while the connection is valid", async () => {
        const connectionStore = useConnectionStore();
        await mountLoaded();
        const popup: { setRawRx?: (channels: number[]) => boolean } = {};
        vi.spyOn(globalThis, "open").mockReturnValue(popup as unknown as Window);
        connectionStore.connectionValid = true;
        vm.openSticksWindow();

        expect(popup.setRawRx!([1500, 1600])).toBe(true);
        expect(mspHelper.setRawRx).toHaveBeenCalledExactlyOnceWith([1500, 1600]);
    });
});
