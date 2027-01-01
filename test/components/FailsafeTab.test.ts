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
import Features from "../../src/js/Features";
import { MIXER_IDS } from "../../src/js/utils/servoMixerModel";
import { nextTick } from "vue";
import FailsafeTab from "../../src/components/tabs/FailsafeTab.vue";
import MSP from "../../src/js/msp";
import { MspDataView } from "../../src/js/msp/mspBytes";
import MSPCodes from "../../src/js/msp/MSPCodes";
import { useFlightControllerStore } from "../../src/stores/fc";

const saveAndReboot = vi.fn();

vi.mock("../../src/js/msp", () => ({ default: { promise: vi.fn() } }));
vi.mock("../../src/js/msp/MSPHelper", () => ({
    mspHelper: { crunch: () => [], sendRxFailConfig: (callback: () => void) => callback() },
}));
vi.mock("../../src/composables/useReboot", () => ({ useReboot: () => ({ saveAndReboot }) }));
vi.mock("../../src/js/localization", () => ({
    i18n: {
        getMessage: (key: string, params?: Record<string, unknown>) =>
            params ? `${key} ${Object.values(params).join(" ")}` : key,
    },
}));

function mountTab() {
    return shallowMount(FailsafeTab, {
        global: {
            renderStubDefaultSlot: true,
            mocks: { $t: (key: string) => key },
        },
    });
}

describe("Failsafe MSP wiring", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        useFlightControllerStore().config.apiVersion = "1.47.0";
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
        saveAndReboot.mockResolvedValue(undefined);
    });

    afterEach(() => {
        wrapper.unmount();
    });

    it("loads the configuration on mount, then takes it as the clean baseline", async () => {
        wrapper = mountTab();
        await flushPromises();

        expect(vi.mocked(MSP.promise).mock.calls[0]).toEqual([MSPCodes.MSP_RX_CONFIG]);
        expect(vi.mocked(MSP.promise).mock.calls.at(-1)).toEqual([MSPCodes.MSP_MODE_RANGES]);
        expect((wrapper.vm as unknown as { configHasChanged: boolean }).configHasChanged).toBe(false);
    });

    it("resets the dirty baseline when the save goes through", async () => {
        wrapper = mountTab();
        await flushPromises();
        const fcStore = useFlightControllerStore();
        const vm = wrapper.vm as unknown as { configHasChanged: boolean; saveConfig: () => Promise<void> };

        fcStore.failsafeConfig.failsafe_delay += 1;
        await nextTick();
        expect(vm.configHasChanged).toBe(true);

        await vm.saveConfig();
        await nextTick();

        expect(saveAndReboot).toHaveBeenCalledOnce();
        expect(vm.configHasChanged).toBe(false);
    });
});

describe("Failsafe channel badges", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        vi.mocked(MSP.promise).mockResolvedValue(undefined);

        const fcStore = useFlightControllerStore();
        fcStore.config.apiVersion = "1.47.0";
        fcStore.rc.active_channels = 8;
        fcStore.rxFailConfig = Array.from({ length: 8 }, () => ({ mode: 1, value: 1500 }));
        fcStore.auxConfig = ["ARM", "ANGLE"];
        fcStore.auxConfigIds = [0, 1];
        fcStore.modeRanges = [
            { id: 0, auxChannelIndex: 0, range: { start: 1700, end: 2100 } },
            { id: 1, auxChannelIndex: 1, range: { start: 1300, end: 1700 } },
            { id: 1, auxChannelIndex: 2, range: { start: 900, end: 900 } }, // unused slot
        ];
        fcStore.servoConfig = [
            { min: 1000, max: 2000, middle: 1500, rate: 100, indexOfChannelToForward: 6, reversedInputSources: 0 },
            { min: 1100, max: 1900, middle: 1500, rate: 100, indexOfChannelToForward: 255, reversedInputSources: 0 },
            { min: 1000, max: 2000, middle: 1500, rate: 100, indexOfChannelToForward: 2, reversedInputSources: 0 },
        ];
    });

    afterEach(() => {
        wrapper.unmount();
    });

    function labels() {
        const vm = wrapper.vm as unknown as { activeChannels: { assignments: { label: string }[] }[] };
        return vm.activeChannels.map((channel) => channel.assignments.map((badge) => badge.label));
    }

    it("uses the same output numbers as Servos for a flying wing and its forwarded channels", async () => {
        const fcStore = useFlightControllerStore();
        fcStore.mixerConfig.mixer = MIXER_IDS.FLYING_WING;
        fcStore.servoConfig.push({ ...fcStore.servoConfig[1], indexOfChannelToForward: 3 });
        wrapper = mountTab();
        await flushPromises();

        expect(labels()[3]).toEqual(["failsafeChannelServoBadge 1 1100 1900"]);
        expect(labels()[6]).toContain("failsafeChannelServoBadge 3 1000 2000");
        expect(labels()[2]).toEqual(["failsafeChannelServoBadge 4 1000 2000"]);
    });

    it("shows both physical outputs when the heli mixer and servo tilt share a forwarded target", async () => {
        const fcStore = useFlightControllerStore();
        fcStore.mixerConfig.mixer = MIXER_IDS.HELI_120_CCPM;
        const features = new Features({ apiVersion: fcStore.config.apiVersion });
        fcStore.features.features = features;
        wrapper = mountTab();
        await flushPromises();

        expect(labels()[6]).toEqual(["failsafeChannelServoBadge 1 1000 2000"]);
        fcStore.features.features.enable("SERVO_TILT");
        expect(labels()[6]).toEqual(["failsafeChannelServoBadge 1 1000 2000", "failsafeChannelServoBadge 5 1000 2000"]);
        expect(labels()[2]).toEqual(["failsafeChannelServoBadge 3 1000 2000"]);
    });

    it("places forwarded outputs after the servo tilt pair", async () => {
        const fcStore = useFlightControllerStore();
        const features = new Features({ apiVersion: fcStore.config.apiVersion });
        features.enable("SERVO_TILT");
        fcStore.features.features = features;
        wrapper = mountTab();
        await flushPromises();

        expect(labels()[6]).toContain("failsafeChannelServoBadge 1 1000 2000");
        expect(labels()[2]).toEqual(["failsafeChannelServoBadge 3 1000 2000"]);
    });

    it("labels aux channels with their mode ranges and forwarding servos", async () => {
        wrapper = mountTab();
        await flushPromises();

        expect(labels()).toEqual([
            [],
            [],
            ["failsafeChannelServoBadge 2 1000 2000"], // second forwarded output
            [],
            ["ARM 1700–2100"],
            ["ANGLE 1300–1700"],
            ["failsafeChannelServoBadge 1 1000 2000"], // servo 1 forwards AUX3
            [],
        ]);
    });
});

describe("Failsafe GPS Rescue return speed", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
    });

    afterEach(() => {
        wrapper.unmount();
    });

    async function mountAt(apiVersion: string) {
        useFlightControllerStore().config.apiVersion = apiVersion;
        wrapper = mountTab();
        await flushPromises();
        return wrapper.vm as unknown as {
            limits: { groundSpeed: { min: number; max: number } };
            gpsRescueGroundSpeed: number;
        };
    }

    it("allows 0 m/s up to API 1.48", async () => {
        const vm = await mountAt("1.48.0");

        expect(vm.limits.groundSpeed).toEqual({ min: 0, max: 30 });
    });

    it("requires at least 2 m/s from API 1.49, matching the firmware's 200 cm/s", async () => {
        const vm = await mountAt("1.49.0");

        expect(vm.limits.groundSpeed).toEqual({ min: 2, max: 30 });
    });

    it("stores the return speed in cm/s", async () => {
        const vm = await mountAt("1.49.0");

        vm.gpsRescueGroundSpeed = 2;

        expect(useFlightControllerStore().gpsRescue.groundSpeed).toBe(200);
    });
});

describe("Failsafe GPS Rescue settings", () => {
    let wrapper: ReturnType<typeof mountTab>;
    let settings: Map<string, string>;
    let writes: string[];
    let persisted: Map<string, string>;
    let failure: "refusal" | "wrong readback" | "timeout" | "late reply" | undefined;

    function reply(command: number, text?: string) {
        const bytes = new TextEncoder().encode(text);
        return {
            command,
            data: new MspDataView(bytes.buffer),
            length: bytes.length,
            unsupported: text === undefined ? 1 : 0,
            crcError: false,
        };
    }

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        const fc = useFlightControllerStore();
        fc.config.apiVersion = "1.50.0";
        fc.config.buildOptions = ["USE_WING"];
        fc.failsafeConfig.failsafe_procedure = 1;
        fc.auxConfig = ["GPS RESCUE"];
        fc.auxConfigIds = [46];
        fc.modeRanges = [{ id: 46, auxChannelIndex: 0, range: { start: 1700, end: 2100 } }];
        settings = new Map(
            Object.entries({
                failsafe_delay: "15",
                gps_rescue_alt_mode: "FIXED_ALT",
                gps_rescue_return_alt: "75",
                gps_rescue_initial_climb: "0",
                gps_rescue_min_start_dist: "150",
                gps_rescue_ascend_rate: "350",
                gps_rescue_descend_rate: "125",
                gps_rescue_min_sats: "8",
                gps_rescue_allow_arming_without_fix: "OFF",
                ap_max_angle: "35",
                ap_hover_throttle: "0",
                ap_throttle_min: "1150",
                ap_throttle_max: "1850",
            }),
        );
        failure = undefined;
        writes = [];
        persisted = new Map(settings);
        saveAndReboot.mockImplementation(async () => {
            persisted = new Map(settings);
        });
        vi.mocked(MSP.promise).mockImplementation(async (code, payload) => {
            if (code === MSPCodes.MSP2_CLI_SETTING_INFO) {
                const info = "type=uint16\nmin=5\nmax=1000\n";
                return reply(code, String.fromCharCode(info.length, 0) + info);
            }
            if (code !== MSPCodes.MSP2_CLI_SETTING || !payload) return;
            const request = new TextDecoder().decode(Uint8Array.from(payload));
            const [name, value] = request.split(" = ");
            if (failure === "timeout" && name === "gps_rescue_ascend_rate") throw new Error("timeout");
            if (failure === "late reply" && name === "gps_rescue_return_alt") {
                return reply(code, "gps_rescue_alt_mode = FIXED_ALT");
            }
            if (!settings.has(name)) return reply(code);
            if (value !== undefined) {
                if (failure === "refusal") return reply(code);
                writes.push(request);
                settings.set(name, value);
            } else if (failure === "wrong readback") {
                return reply(code, `${name} = OFF`);
            }
            return reply(code, `${name} = ${settings.get(name)}`);
        });
    });

    afterEach(() => wrapper.unmount());

    async function load() {
        wrapper = mountTab();
        await flushPromises();
        return wrapper.vm as unknown as {
            saveConfig: () => Promise<boolean>;
            configHasChanged: boolean;
            gpsRescueAllowArmingWithoutFix: boolean;
            gpsRescueAscendRate: number;
            gpsRescueDescendRate: number;
            gpsRescueGroundSpeed: number;
            limits: { minStartDist: { max: number } };
        };
    }

    const row = (item: string) => wrapper.find(`[label="failsafeGpsRescueItem${item}"]`);

    it("saves only the wing switch with DROP and manual Rescue, then reloads it from the FC", async () => {
        const vm = await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(true);
        expect(row("GroundSpeed").exists()).toBe(false);
        expect(row("DescentDistance").exists()).toBe(false);
        expect(row("SanityChecks").exists()).toBe(false);
        expect(row("ReturnAltitude").exists()).toBe(true);
        expect(row("MinDth").attributes("help")).toBe("failsafeGpsRescueWingMinStartDistHelp");
        expect(vm.limits.minStartDist.max).toBe(1000);
        expect(vm.gpsRescueAscendRate).toBe(3.5);
        expect(vm.gpsRescueDescendRate).toBe(1.25);
        expect(useFlightControllerStore().gpsRescue).toMatchObject({
            angle: 35,
            throttleHover: 0,
            throttleMin: 1150,
            throttleMax: 1850,
            returnAltitudeM: 75,
            initialClimbM: 0,
            minStartDistM: 150,
            minSats: 8,
        });
        const toggle = wrapper.getComponent({ name: "Switch" });
        expect(toggle.props("modelValue")).toBe(false);
        toggle.vm.$emit("update:modelValue", true);
        await nextTick();
        expect(vm.configHasChanged).toBe(true);
        const button = wrapper.getComponent({ name: "Button" });
        expect(button.props("disabled")).toBeFalsy();
        button.vm.$emit("click");
        await flushPromises();
        expect(writes).toEqual(["gps_rescue_allow_arming_without_fix = ON"]);
        expect(saveAndReboot).toHaveBeenCalledOnce();
        wrapper.unmount();
        settings = new Map(persisted);
        useFlightControllerStore().gpsRescue.allowArmingWithoutFix = 0;
        expect((await load()).gpsRescueAllowArmingWithoutFix).toBe(true);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_GPS_RESCUE);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_SET_GPS_RESCUE, expect.anything());
    });

    it("shows shared Rescue controls without multirotor autopilot settings on a stock wing", async () => {
        for (const name of ["ap_max_angle", "ap_hover_throttle", "ap_throttle_min", "ap_throttle_max"]) {
            settings.delete(name);
        }
        await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(true);
        for (const item of ["Angle", "ThrottleMin", "ThrottleMax", "ThrottleHover"]) {
            expect(row(item).exists()).toBe(false);
        }
    });

    it("keeps the Rescue settings hidden when DROP has no manual mode", async () => {
        useFlightControllerStore().modeRanges = [];
        await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(false);
    });

    it("does not present autopilot settings alone as Rescue or fall back to legacy", async () => {
        useFlightControllerStore().config.buildOptions = [];
        settings = new Map([
            ["failsafe_delay", "15"],
            ["ap_max_angle", "30"],
        ]);
        const vm = await load();
        expect(row("Angle").exists()).toBe(false);
        await vm.saveConfig();
        expect(writes).toEqual([]);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_GPS_RESCUE);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_SET_GPS_RESCUE, expect.anything());
    });

    it("skips both legacy commands on a wing without named settings", async () => {
        settings.clear();
        const vm = await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(false);
        useFlightControllerStore().failsafeConfig.failsafe_delay++;
        await vm.saveConfig();
        expect(saveAndReboot).toHaveBeenCalledOnce();
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_GPS_RESCUE);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_SET_GPS_RESCUE, expect.anything());
    });

    it.each(["timeout", "late reply"] as const)(
        "blocks a partial load after a %s and recovers on reopen",
        async (fault) => {
            vi.spyOn(console, "error").mockImplementation(() => {});
            useFlightControllerStore().config.buildOptions = [];
            failure = fault;
            await load();
            expect(wrapper.text()).toContain("failsafeLoadFailed");
            expect(wrapper.getComponent({ name: "Button" }).props("disabled")).toBe(true);
            expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_GPS_RESCUE);
            wrapper.unmount();
            failure = undefined;
            await load();
            expect(row("ReturnAltitude").exists()).toBe(true);
            expect(row("AllowArmingWithoutFix").exists()).toBe(true);
        },
    );

    it.each(["refusal", "wrong readback"] as const)(
        "keeps the edit pending on %s and retries before saving",
        async (fault) => {
            vi.spyOn(console, "error").mockImplementation(() => {});
            const vm = await load();
            vm.gpsRescueAllowArmingWithoutFix = true;
            const name = "gps_rescue_allow_arming_without_fix";
            failure = fault;
            await expect(vm.saveConfig()).resolves.toBe(false);
            expect(vm.configHasChanged).toBe(true);
            expect(saveAndReboot).not.toHaveBeenCalled();
            failure = undefined;
            await expect(vm.saveConfig()).resolves.toBe(true);
            expect(persisted.get(name)).toBe("ON");
            expect(vm.configHasChanged).toBe(false);
        },
    );

    it("can restore OFF after ON reached RAM but the EEPROM write failed", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const vm = await load();
        vm.gpsRescueAllowArmingWithoutFix = true;
        saveAndReboot.mockRejectedValueOnce(new Error("EEPROM timeout"));
        await expect(vm.saveConfig()).resolves.toBe(false);
        const name = "gps_rescue_allow_arming_without_fix";
        expect(settings.get(name)).toBe("ON");
        expect(persisted.get(name)).toBe("OFF");
        vm.gpsRescueAllowArmingWithoutFix = false;
        await nextTick();
        expect(vm.configHasChanged).toBe(true);
        await expect(vm.saveConfig()).resolves.toBe(true);
        expect(settings.get(name)).toBe("OFF");
        expect(persisted.get(name)).toBe("OFF");
        expect(vm.configHasChanged).toBe(false);
    });

    it("never writes a refused legacy section back from stale store values", async () => {
        const fc = useFlightControllerStore();
        fc.config.apiVersion = "1.47.0";
        fc.config.buildOptions = [];
        fc.gpsRescue.allowArmingWithoutFix = 1;
        vi.mocked(MSP.promise).mockImplementation(async (code) => {
            if (code === MSPCodes.MSP_GPS_RESCUE) return reply(code);
        });
        const vm = await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(false);
        fc.failsafeConfig.failsafe_delay++;
        await vm.saveConfig();
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_SET_GPS_RESCUE, expect.anything());
    });

    it("uses the legacy packet only after a successful multirotor read and reports a refused write", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        settings.clear();
        useFlightControllerStore().config.buildOptions = [];
        vi.mocked(MSP.promise).mockImplementation(async (code) => {
            if (code === MSPCodes.MSP_GPS_RESCUE) return reply(code, " ".repeat(26));
            if (code === MSPCodes.MSP_SET_GPS_RESCUE || code === MSPCodes.MSP2_CLI_SETTING) return reply(code);
        });
        const vm = await load();
        expect(row("AllowArmingWithoutFix").exists()).toBe(true);
        vm.gpsRescueAllowArmingWithoutFix = true;
        await expect(vm.saveConfig()).resolves.toBe(false);
        expect(MSP.promise).toHaveBeenCalledWith(MSPCodes.MSP_SET_GPS_RESCUE, []);
        expect(saveAndReboot).not.toHaveBeenCalled();
    });

    it("round trips multirotor lookups and rates and hides just the missing field", async () => {
        const fc = useFlightControllerStore();
        fc.config.buildOptions = [];
        fc.failsafeConfig.failsafe_procedure = 2;
        fc.modeRanges = [];
        settings.delete("gps_rescue_min_sats");
        settings.set("gps_rescue_ground_speed", "1350");
        settings.set("gps_rescue_descent_dist", "80");
        settings.set("gps_rescue_sanity_checks", "RESCUE_SANITY_FS_ONLY");
        const vm = await load();
        expect(row("MinSats").exists()).toBe(false);
        expect(row("GroundSpeed").exists()).toBe(true);
        expect(vm.gpsRescueGroundSpeed).toBe(13.5);
        expect(fc.gpsRescue.sanityChecks).toBe(2);
        expect(fc.gpsRescue.descentDistanceM).toBe(80);
        fc.gpsRescue.altitudeMode = 2;
        fc.gpsRescue.sanityChecks = 1;
        vm.gpsRescueAscendRate = 2.3;
        vm.gpsRescueDescendRate = 0.25;
        vm.gpsRescueGroundSpeed = 2;
        await nextTick();
        expect(row("ReturnAltitude").exists()).toBe(false);
        await vm.saveConfig();
        expect(writes.sort()).toEqual([
            "gps_rescue_alt_mode = CURRENT_ALT",
            "gps_rescue_ascend_rate = 230",
            "gps_rescue_descend_rate = 25",
            "gps_rescue_ground_speed = 200",
            "gps_rescue_sanity_checks = RESCUE_SANITY_ON",
        ]);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_GPS_RESCUE);
    });
});
