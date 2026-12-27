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

import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { flushPromises, shallowMount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { computed, defineComponent, h, ref } from "vue";

const connection = vi.hoisted(() => ({
    disconnect: vi.fn(),
    connect: vi.fn(),
    /** Whether the link is open, as the panel is told; a test may close it. */
    open: null as { value: boolean } | null,
    /** What the target field holds; a test may empty it. */
    target: null as { value: string } | null,
}));
const failsafe = vi.hoisted(() => ({ needsConfirm: false }));
/** The Flight Plan tab's shared plan, as the mission panel sees it. */
const flightPlan = vi.hoisted(() => ({ waypoints: { value: [] as unknown[] }, replacePlan: vi.fn() }));
vi.mock("../../src/composables/useFlightPlan", async () => {
    const { computed } = await import("vue");
    return {
        useFlightPlan: () => ({
            sortedWaypoints: computed(() => flightPlan.waypoints.value),
            waypoints: computed(() => flightPlan.waypoints.value),
            planLoads: computed(() => 0),
            replacePlan: flightPlan.replacePlan,
        }),
    };
});

/** The guided panel's onReady; tests call it with a stand-in for the OpenLayers map. */
const located = vi.hoisted(() => ({ onReady: null as ((instance: unknown) => void) | null }));

vi.mock("i18next-vue", () => ({
    useTranslation: () => ({
        // An outcome is worded from two texts: the command and what the vehicle answered.
        t: (key: string, params?: { command?: string; result?: string; seconds?: string }) => {
            if (key === "mavlinkResultFor") {
                return `${params?.command}: ${params?.result}`;
            }
            return params?.seconds === undefined ? key : `${key}:${params.seconds}`;
        },
        i18next: { exists: () => false },
    }),
}));
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/msp", () => ({ default: { promise: vi.fn() } }));
vi.mock("../../src/composables/useMavlinkConnection", () => ({
    MAVLINK_BAUD_RATES: [57600],
    useMavlinkConnection: () => {
        connection.open ??= ref(true);
        const open = connection.open;
        connection.target ??= ref("tcp://127.0.0.1:5762");
        const target = connection.target;
        return {
            target,
            defaultTarget: "ws://127.0.0.1:5862",
            baudRate: ref(57600),
            ports: ref([]),
            error: ref(null),
            isSerialTarget: computed(() => false),
            targetSupported: computed(() => target.value.trim() !== ""),
            connected: computed(() => open.value),
            connecting: computed(() => false),
            refreshPorts: vi.fn(),
            requestPort: vi.fn(),
            connect: connection.connect,
            disconnect: connection.disconnect,
        };
    },
}));
// The guided map is OpenLayers; the panel tests hand it a stand-in through onReady instead.
vi.mock("../../src/composables/useLocatedMap", async () => {
    const { ref } = await import("vue");
    return {
        useLocatedMap: (options: { onReady: (instance: unknown) => void }) => {
            located.onReady = options.onReady;
            return { mapRef: ref(null), mapContainerRef: ref(null), isLoading: ref(false) };
        },
    };
});
vi.mock("../../src/composables/useMavlinkGcsFailsafe", () => ({
    useMavlinkGcsFailsafe: () => ({
        failsafeState: computed(() => "on"),
        disconnectNeedsConfirm: computed(() => failsafe.needsConfirm),
    }),
}));

import type { SerialProtocol } from "../../src/js/serial";
import type { CommandResult } from "../../src/js/protocols/mavlink/commands";
import MavlinkLinkPanel from "../../src/components/tabs/mavlink/MavlinkLinkPanel.vue";
import MavlinkParamsPanel from "../../src/components/tabs/mavlink/MavlinkParamsPanel.vue";
import MavlinkControlPanel from "../../src/components/tabs/mavlink/MavlinkControlPanel.vue";
import MavlinkGuidedPanel from "../../src/components/tabs/mavlink/MavlinkGuidedPanel.vue";
import MavlinkMissionList from "../../src/components/tabs/mavlink/MavlinkMissionList.vue";
import MavlinkMissionPanel from "../../src/components/tabs/mavlink/MavlinkMissionPanel.vue";
import MavlinkStatusPanel from "../../src/components/tabs/mavlink/MavlinkStatusPanel.vue";
import MavlinkTelemetryPanel from "../../src/components/tabs/mavlink/MavlinkTelemetryPanel.vue";
import MavlinkPlanLoadedNotice from "../../src/components/tabs/mavlink/MavlinkPlanLoadedNotice.vue";
import MavlinkVehicleMission from "../../src/components/tabs/mavlink/MavlinkVehicleMission.vue";
import { useConnectionStore } from "../../src/stores/connection";
import { useMavlinkMissionStore } from "../../src/stores/mavlinkMission";
import { useMavlinkPlanReadStore } from "../../src/stores/mavlinkPlanRead";
import { fromLonLat } from "ol/proj";
import { useMavlinkControlStore } from "../../src/stores/mavlinkControl";
import { useMavlinkSettingsRead } from "../../src/composables/useMavlinkSettingsRead";
import {
    MAV_CMD,
    MAV_FRAME,
    MAV_LANDED_STATE,
    MAV_MISSION_RESULT,
    MAV_MODE_FLAG,
    MAV_PARAM_TYPE,
    MAV_PROTOCOL_CAPABILITY,
    MAV_RESULT,
    MISSION_STATE,
} from "../../src/js/protocols/mavlink/definitions";
import { useMavlinkStore } from "../../src/stores/mavlink";
import { useMavlinkParamsStore } from "../../src/stores/mavlinkParams";
import {
    chunk,
    FakeTransport,
    gpsFixFrame,
    landedFrame,
    positionFrame,
    vehicleFrame,
    vehicleHeartbeat,
} from "../js/mavlinkFakes";

// Renders a dialog's body and footer while open, so its buttons can be reached.
const DialogStub = defineComponent({
    props: { modelValue: Boolean, title: { type: String, default: "" } },
    setup(props, { slots }) {
        return () => (props.modelValue ? h("div", [slots.default?.(), slots.footer?.()]) : null);
    },
});

const mountOptions = {
    global: {
        renderStubDefaultSlot: true,
        mocks: { $t: (key: string) => key },
        stubs: { Dialog: DialogStub },
    },
};

/** The mission panel with its list and notice rendered, which the panel shares with the Fly view. */
const missionMountOptions = {
    global: {
        ...mountOptions.global,
        stubs: { Dialog: DialogStub, MavlinkMissionList: false, MavlinkMissionNotice: false },
    },
};

/** Clicks a stubbed button: the stub has no DOM click handler, so emit the component event. */
async function click(wrapper: ReturnType<typeof shallowMount>, testId: string): Promise<void> {
    (wrapper.findComponent(`[data-testid="${testId}"]`) as VueWrapper).vm.$emit("click");
    await flushPromises();
}

describe("MavlinkLinkPanel", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        connection.disconnect.mockReset();
        if (connection.open) {
            connection.open.value = true;
        }
        if (connection.target) {
            connection.target.value = "tcp://127.0.0.1:5762";
        }
    });

    it("disconnects at once when nothing is at stake", async () => {
        failsafe.needsConfirm = false;
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        await click(wrapper, "mavlink-disconnect");
        expect(connection.disconnect).toHaveBeenCalledOnce();
    });

    it("asks first when the vehicle is armed and the GCS failsafe may act", async () => {
        failsafe.needsConfirm = true;
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        await click(wrapper, "mavlink-disconnect");
        expect(connection.disconnect).not.toHaveBeenCalled();

        await click(wrapper, "mavlink-disconnect-confirm");
        expect(connection.disconnect).toHaveBeenCalledOnce();
    });

    it("turns Connect into Disconnect in place, so that the keyboard's focus is not removed with it", async () => {
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        const disconnect = wrapper.find('[data-testid="mavlink-disconnect"]').element;
        connection.open!.value = false;
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-disconnect"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="mavlink-connect"]').element).toBe(disconnect);
    });

    it("has every box say the same, and what to do, of a closed link and of one that waits for a heartbeat", async () => {
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const mounted = [
            [MavlinkControlPanel, "mavlink-control-no-vehicle"],
            [MavlinkMissionList, "mavlink-mission-no-vehicle"],
            [MavlinkTelemetryPanel, "mavlink-telemetry-no-vehicle"],
            [MavlinkGuidedPanel, "mavlink-guided-blocked"],
        ].map(([panel, testId]) => {
            const wrapper = shallowMount(panel as typeof MavlinkControlPanel, mountOptions);
            return { wrapper, text: () => wrapper.find(`[data-testid="${testId as string}"]`).text() };
        });
        const status = shallowMount(MavlinkStatusPanel, mountOptions);
        mounted.push({ wrapper: status as (typeof mounted)[number]["wrapper"], text: () => status.text() });
        // A box left mounted goes on working after the test, on the state the tests share.
        onTestFinished(() => mounted.forEach(({ wrapper }) => wrapper.unmount()));
        const texts = () => mounted.map(({ text }) => text());
        expect(texts()).toEqual(Array(5).fill("mavlinkNoLinkNote"));

        // Open, and no vehicle has been heard yet: not "no link".
        await mavlink.connect("tcp://127.0.0.1:5762");
        await flushPromises();
        expect(texts()).toEqual(Array(5).fill("mavlinkNoVehicleNote"));
        await mavlink.disconnect();
    });

    it("offers the platform's default target as the example, and says why Connect is off with no target", async () => {
        connection.open!.value = false;
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        expect(wrapper.find('[data-testid="mavlink-target"]').attributes("placeholder")).toBe("ws://127.0.0.1:5862");
        expect(wrapper.find('[data-testid="mavlink-target-empty"]').exists()).toBe(false);

        connection.target!.value = " ";
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-target-empty"]').text()).toBe("mavlinkTargetEmpty");
        expect(wrapper.find('[data-testid="mavlink-connect"]').attributes("disabled")).toBe("true");
    });

    // The keyboard skips a button that is off, so the reason is read with the field.
    it("ties the reason why Connect is off to the target field", async () => {
        connection.open!.value = false;
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        const describedBy = () => wrapper.find('[data-testid="mavlink-target"]').attributes("aria-describedby");
        expect(describedBy()).toBeUndefined();

        connection.target!.value = "";
        await flushPromises();
        const note = wrapper.find('[data-testid="mavlink-target-empty"]');
        expect(note.attributes("id")).toBeTruthy();
        expect(describedBy()).toBe(note.attributes("id"));
    });

    it("says that a vehicle went silent once, in the MAVLink box, and only shows it in the Vehicle box", async () => {
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const status = shallowMount(MavlinkStatusPanel, mountOptions);
        onTestFinished(() => status.unmount());
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await vi.advanceTimersByTimeAsync(4000);

        const lost = status.find('[data-testid="mavlink-status-lost"]');
        expect(lost.text()).toBe("mavlinkVehicleLost");
        expect(status.find('[role="alert"]').exists()).toBe(false);
        vi.useRealTimers();
        await mavlink.disconnect();
    });

    it("does not say No of the parameter protocol before the vehicle has said what it supports", async () => {
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const status = shallowMount(MavlinkStatusPanel, mountOptions);
        onTestFinished(() => status.unmount());
        const protocol = () => status.find('[data-testid="mavlink-params-protocol"]').text();
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await flushPromises();
        expect(protocol()).toBe("mavlinkNoData");

        transport.receive(vehicleFrame("AUTOPILOT_VERSION", { ...autopilotVersionFields(), capabilities: 0n }));
        await flushPromises();
        expect(protocol()).toBe("mavlinkNo");

        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields()));
        await flushPromises();
        expect(protocol()).toBe("mavlinkYes");
        await mavlink.disconnect();
    });

    it("says in words whether a vehicle answers on the link", async () => {
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        const state = () => wrapper.find('[data-testid="mavlink-link-state"]').text();
        // No link is a warning too, as in the boxes below.
        expect(state()).toBe("mavlinkNotConnected");
        expect(wrapper.find('[data-testid="mavlink-link-state"]').classes()).not.toContain("text-muted");
        await mavlink.connect("tcp://127.0.0.1:5762");
        await flushPromises();
        expect(state()).toBe("mavlinkNoVehicle");

        transport.receive(vehicleHeartbeat());
        await flushPromises();
        expect(state()).toBe("mavlinkLinkVehicleConnected");
        const stateClasses = () => wrapper.find('[data-testid="mavlink-link-state"]').classes();
        expect(stateClasses()).toContain("text-muted");

        // A lost vehicle does not look like a connected one.
        await vi.advanceTimersByTimeAsync(4000);
        expect(state()).toBe("mavlinkVehicleLost");
        expect(stateClasses()).not.toContain("text-muted");
        vi.useRealTimers();
        await mavlink.disconnect();
    });

    it("warns while connected that the GCS failsafe is on", () => {
        const wrapper = shallowMount(MavlinkLinkPanel, mountOptions);
        expect(wrapper.text()).toContain("mavlinkGcsFailsafeWarning");
    });
});

describe("MavlinkParamsPanel", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    function withParams() {
        const store = useMavlinkParamsStore();
        store.params = [
            {
                id: "SR_POS",
                value: 1,
                type: MAV_PARAM_TYPE.UINT8,
                cliName: "mavlink_pos_rate",
                options: null,
                min: 0,
                max: 50,
            },
            {
                id: "GCS_SYSID",
                value: 0,
                type: MAV_PARAM_TYPE.UINT8,
                cliName: null,
                options: null,
                min: null,
                max: null,
            },
        ];
        store.loadedFrom = "mavlink";
        return store;
    }

    it("groups the settings, ground station first", () => {
        withParams();
        const text = shallowMount(MavlinkParamsPanel, mountOptions).text();
        expect(text.indexOf("mavlinkParamGroupGcs")).toBeLessThan(text.indexOf("mavlinkParamGroupStreamRate"));
    });

    it("writes a change and shows a refusal on its row", async () => {
        const store = withParams();
        const set = vi.fn().mockResolvedValue({ ok: false, reason: "rejected", error: 2 });
        store.set = set;
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);

        const input = wrapper.findComponent('[data-testid="mavlink-param-SR_POS"]') as VueWrapper;
        input.vm.$emit("update:model-value", 99);
        await flushPromises();

        expect(set).toHaveBeenCalledWith("SR_POS", 99);
        expect(wrapper.text()).toContain("mavlinkParamRejected");
    });

    it("keeps a field on while its value is written, so that the keyboard stays in it", async () => {
        const store = withParams();
        let answer: (result: { ok: true }) => void = () => {};
        store.set = vi.fn(() => new Promise<{ ok: true }>((resolve) => (answer = resolve)));
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        const field = () => wrapper.find('[data-testid="mavlink-param-SR_POS"]');

        (wrapper.findComponent('[data-testid="mavlink-param-SR_POS"]') as VueWrapper).vm.$emit(
            "update:model-value",
            99,
        );
        await flushPromises();
        // A field that is turned off loses the focus: stepping a value with the arrow keys stopped after one.
        expect(field().attributes("disabled")).not.toBe("true");
        answer({ ok: true });
        await flushPromises();

        // Off while the list is read, when the values are about to be replaced.
        store.loading = true;
        await flushPromises();
        expect(field().attributes("disabled")).toBe("true");
    });

    it("lets only the newest write of a setting say how its row ended", async () => {
        const store = withParams();
        const answers: ((result: { ok: true } | { ok: false; reason: "timeout" }) => void)[] = [];
        store.set = vi.fn(() => new Promise((resolve) => answers.push(resolve))) as typeof store.set;
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        const field = wrapper.findComponent('[data-testid="mavlink-param-SR_POS"]') as VueWrapper;

        field.vm.$emit("update:model-value", 2);
        field.vm.$emit("update:model-value", 3);
        await flushPromises();
        // The first write ends unanswered after the second has started, and the second is accepted.
        answers[0]({ ok: false, reason: "timeout" });
        await flushPromises();
        expect(wrapper.text()).not.toContain("mavlinkParamTimeout");
        answers[1]({ ok: true });
        await flushPromises();
        expect(wrapper.text()).not.toContain("mavlinkParamTimeout");
    });

    it("shows the value asked for until its write is answered, so that the next step starts from it", async () => {
        const store = withParams();
        let answer: (result: { ok: true }) => void = () => {};
        store.set = vi.fn(() => new Promise<{ ok: true }>((resolve) => (answer = resolve)));
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        const field = () => wrapper.findComponent('[data-testid="mavlink-param-SR_POS"]') as VueWrapper;

        field().vm.$emit("update:model-value", 2);
        await flushPromises();
        expect((field().props() as { modelValue: number }).modelValue).toBe(2);
        // The vehicle kept another value: the field shows what is stored.
        store.params[0].value = 5;
        answer({ ok: true });
        await flushPromises();
        expect((field().props() as { modelValue: number }).modelValue).toBe(5);
    });

    it("drops a row's error and the save outcome with the list they were about", async () => {
        const store = withParams();
        store.unsaved = true;
        store.set = vi.fn().mockResolvedValue({ ok: false, reason: "timeout" });
        store.save = vi.fn().mockResolvedValue({ ok: true });
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        (wrapper.findComponent('[data-testid="mavlink-param-SR_POS"]') as VueWrapper).vm.$emit("update:model-value", 9);
        await flushPromises();
        await click(wrapper, "mavlink-params-save");
        expect(wrapper.text()).toContain("mavlinkParamTimeout");
        expect(wrapper.find('[data-testid="mavlink-params-save-outcome"]').exists()).toBe(true);

        // A read, or the end of the session, replaces the list.
        store.params = store.params.map((param) => ({ ...param }));
        await flushPromises();
        expect(wrapper.text()).not.toContain("mavlinkParamTimeout");
        expect(wrapper.find('[data-testid="mavlink-params-save-outcome"]').exists()).toBe(false);
    });

    it("saves only when there are unsaved changes", async () => {
        const store = withParams();
        const save = vi.fn().mockResolvedValue({ ok: true });
        store.save = save;
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        expect(wrapper.find('[data-testid="mavlink-params-save"]').attributes("disabled")).toBeDefined();

        store.unsaved = true;
        await flushPromises();
        // Told to a screen reader too: it appears inside the live region that holds the save's outcome.
        const unsaved = wrapper.find('[data-testid="mavlink-params-unsaved"]');
        expect(unsaved.text()).toBe("mavlinkParamsUnsaved");
        expect(unsaved.element.closest("output")).not.toBeNull();
        await click(wrapper, "mavlink-params-save");
        expect(save).toHaveBeenCalledOnce();
    });

    it("says that a read failed, in the box and in the log, and that nothing was read yet", async () => {
        const store = useMavlinkParamsStore();
        useConnectionStore().connectionValid = true;
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        onTestFinished(() => wrapper.unmount());
        const failed = () => wrapper.find('[data-testid="mavlink-params-load-failed"]');
        const notRead = () => wrapper.find('[data-testid="mavlink-params-not-read"]');
        expect(notRead().text()).toBe("mavlinkParamsNotRead");
        expect(failed().exists()).toBe(false);

        store.loadFailed = true;
        await flushPromises();
        expect(failed().text()).toBe("mavlinkParamsLoadFailed");
        expect([...failed().element.closest("output")!.classList]).toContain("text-error");
        expect(notRead().exists()).toBe(false);
        const { gui_log } = await import("../../src/js/gui_log");
        expect(gui_log).toHaveBeenCalledWith("mavlinkParamsLoadFailed");

        store.loadFailed = false;
        store.loadedFrom = "cli";
        await flushPromises();
        expect(failed().exists()).toBe(false);
        expect(notRead().exists()).toBe(false);
    });

    // Another vehicle took over while the save waited: the old vehicle's save ends unanswered.
    it("does not show a save's outcome for a list that replaced the one it saved", async () => {
        const store = withParams();
        store.unsaved = true;
        let answer: (result: { ok: false; reason: "timeout" }) => void = () => {};
        store.save = vi.fn(() => new Promise<{ ok: false; reason: "timeout" }>((resolve) => (answer = resolve)));
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        await click(wrapper, "mavlink-params-save");
        store.params = store.params.map((param) => ({ ...param }));
        await flushPromises();
        answer({ ok: false, reason: "timeout" });
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-params-save-outcome"]').exists()).toBe(false);
    });

    it("says by the Save button how the save ended, and why it failed as far as that is known", async () => {
        const store = withParams();
        store.unsaved = true;
        const wrapper = shallowMount(MavlinkParamsPanel, mountOptions);
        const outcome = () => wrapper.find('[data-testid="mavlink-params-save-outcome"]');
        expect(outcome().exists()).toBe(false);
        // The colour is on the live region that holds the outcome.
        const colour = () => [...outcome().element.closest("output")!.classList];

        for (const [result, text] of [
            [{ ok: false, reason: "rejected" }, "mavlinkParamsSaveFailed"],
            [{ ok: false, reason: "timeout" }, "mavlinkParamsSaveTimeout"],
            [{ ok: false, reason: "unavailable" }, "mavlinkParamsBackendChanged"],
        ] as const) {
            store.save = vi.fn().mockResolvedValue(result);
            await click(wrapper, "mavlink-params-save");
            expect(outcome().text()).toBe(text);
            expect(colour()).toContain("text-error");
        }

        store.save = vi.fn().mockResolvedValue({ ok: true });
        await click(wrapper, "mavlink-params-save");
        expect(outcome().text()).toBe("mavlinkParamsSaved");
        expect(colour()).not.toContain("text-error");
    });
});

function autopilotVersionFields() {
    return {
        capabilities: BigInt(MAV_PROTOCOL_CAPABILITY.PARAM_ENCODE_BYTEWISE),
        uid: 0n,
        flight_sw_version: 0,
        middleware_sw_version: 0,
        os_sw_version: 0,
        board_version: 0,
        vendor_id: 0,
        product_id: 0,
        flight_custom_version: [],
        middleware_custom_version: [],
        os_custom_version: [],
    };
}

/** Hosts the composable as the Flight Plan tab does. */
const SettingsReadHost = defineComponent({
    setup() {
        useMavlinkSettingsRead();
        return () => null;
    },
});

describe("useMavlinkSettingsRead", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("reads the settings once the vehicle offers the parameter protocol", async () => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const params = useMavlinkParamsStore();
        const load = vi.fn().mockResolvedValue(undefined);
        params.load = load;

        shallowMount(SettingsReadHost, mountOptions);
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        expect(load).not.toHaveBeenCalled();

        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields()));
        await flushPromises();
        expect(load).toHaveBeenCalledOnce();

        // Another vehicle takes over; it serves its own settings, which are read too.
        params.loadedFrom = null;
        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields(), { sysid: 2 }));
        await flushPromises();
        expect(load).toHaveBeenCalledTimes(2);
        await mavlink.disconnect();
    });

    it("stays settled for the present vehicle when an earlier vehicle's read ends later", async () => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const params = useMavlinkParamsStore();
        const ends: (() => void)[] = [];
        params.load = vi.fn(() => new Promise<void>((resolve) => ends.push(resolve)));
        let settled: { value: boolean } = { value: false };
        shallowMount(
            defineComponent({
                setup() {
                    settled = useMavlinkSettingsRead().settled;
                    return () => null;
                },
            }),
            mountOptions,
        );
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields()));
        await flushPromises();
        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields(), { sysid: 2 }));
        await flushPromises();
        expect(ends).toHaveLength(2);

        ends[1]();
        await flushPromises();
        expect(settled.value).toBe(true);
        ends[0]();
        await flushPromises();
        expect(settled.value).toBe(true);
        await mavlink.disconnect();
    });

    it("starts the read that another load blocked once that load ends", async () => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const params = useMavlinkParamsStore();
        const load = vi.fn().mockResolvedValue(undefined);
        params.load = load;
        params.loading = true;

        shallowMount(SettingsReadHost, mountOptions);
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields()));
        await flushPromises();
        expect(load).not.toHaveBeenCalled();

        params.loading = false;
        await flushPromises();
        expect(load).toHaveBeenCalledOnce();
        await mavlink.disconnect();
    });

    it("does not repeat a read that failed for the same vehicle", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        setActivePinia(createPinia());
        const transport = new FakeTransport();
        const mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        const params = useMavlinkParamsStore();
        // As the store does: busy while it runs, then nothing loaded and the failure kept, not thrown.
        const load = vi.fn(async () => {
            params.loading = true;
            await Promise.resolve();
            params.loading = false;
            params.loadFailed = true;
        });
        params.load = load;

        shallowMount(SettingsReadHost, mountOptions);
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        transport.receive(vehicleFrame("AUTOPILOT_VERSION", autopilotVersionFields()));
        await flushPromises();
        await vi.advanceTimersByTimeAsync(1000);
        transport.receive(vehicleHeartbeat());
        await flushPromises();
        expect(load).toHaveBeenCalledOnce();
        await mavlink.disconnect();
    });
});

describe("MavlinkControlPanel", () => {
    let mavlink: ReturnType<typeof useMavlinkStore>;
    let control: ReturnType<typeof useMavlinkControlStore>;
    let transport: FakeTransport;

    beforeEach(async () => {
        setActivePinia(createPinia());
        transport = new FakeTransport();
        mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        control = useMavlinkControlStore();
        await mavlink.connect("tcp://127.0.0.1:5762");
    });

    afterEach(async () => {
        await mavlink.disconnect();
    });

    function heartbeat(armed: boolean) {
        const baseMode = MAV_MODE_FLAG.CUSTOM_MODE_ENABLED | (armed ? MAV_MODE_FLAG.SAFETY_ARMED : 0);
        transport.receive(
            vehicleFrame("HEARTBEAT", {
                type: 2,
                autopilot: 22,
                base_mode: baseMode,
                custom_mode: 0,
                system_status: 3,
            }),
        );
    }

    it.each([
        ["mavlink-arm", false, "arm"],
        ["mavlink-disarm", true, "disarm"],
        ["mavlink-rtl", true, "returnToLaunch"],
    ] as const)("sends nothing from %s until confirmed", async (button, armed, action) => {
        heartbeat(armed);
        const spy = vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        control[action] = spy;
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();

        await click(wrapper, button);
        expect(spy).not.toHaveBeenCalled();
        await click(wrapper, "mavlink-confirm");
        expect(spy).toHaveBeenCalledOnce();
        expect(wrapper.text()).toContain("mavlinkResultAccepted");
    });

    it("says why Return to launch is off while the vehicle is disarmed", async () => {
        heartbeat(false);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const note = () => wrapper.find('[data-testid="mavlink-rtl-needs-armed"]');
        expect(wrapper.find('[data-testid="mavlink-rtl"]').attributes("disabled")).toBe("true");
        expect(note().text()).toBe("mavlinkReturnToLaunchNeedsArmed");
        heartbeat(true);
        await flushPromises();
        expect(note().exists()).toBe(false);
    });

    it("stops waiting for flight modes that the vehicle never sends, and says so", async () => {
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        // Nothing answers the requests for AVAILABLE_MODES.
        heartbeat(false);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const select = () => wrapper.find('[data-testid="mavlink-mode"]');
        expect(select().attributes("loading")).toBe("true");
        expect(wrapper.find('[data-testid="mavlink-modes-unavailable"]').exists()).toBe(false);

        await vi.advanceTimersByTimeAsync(3000);
        expect(control.modesUnavailable).toBe(true);
        expect(select().attributes("loading")).toBe("false");
        expect(wrapper.find('[data-testid="mavlink-modes-unavailable"]').text()).toBe("mavlinkModesUnavailable");
    });

    it("turns Arm into Disarm in place, so that the keyboard's focus is not removed with it", async () => {
        heartbeat(false);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const arm = wrapper.find('[data-testid="mavlink-arm"]').element;
        heartbeat(true);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-arm"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="mavlink-disarm"]').element).toBe(arm);
    });

    it("names the command an outcome is about, and shows progress on its button until the answer", async () => {
        heartbeat(false);
        let answer: (result: CommandResult) => void = () => {};
        control.arm = vi.fn(() => new Promise((resolve) => (answer = resolve))) as unknown as typeof control.arm;
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const loading = () => wrapper.find('[data-testid="mavlink-arm"]').attributes("loading");
        expect(loading()).toBe("false");

        await click(wrapper, "mavlink-arm");
        await click(wrapper, "mavlink-confirm");
        expect(loading()).toBe("true");
        expect(wrapper.find('[data-testid="mavlink-rtl"]').attributes("loading")).toBe("false");

        answer({ result: MAV_RESULT.DENIED, resultParam2: 0 });
        await flushPromises();
        expect(loading()).toBe("false");
        // "Refused" alone would not say what was: the arm, not a mode change made meanwhile.
        expect(wrapper.find("output").text()).toBe("mavlinkArm: mavlinkResultRefused");
    });

    it("says that nothing can be sent to a vehicle that went silent, in place of the arming note", async () => {
        heartbeat(false);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-control-silent"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="mavlink-arm-msp-note"]').exists()).toBe(true);

        mavlink.now = mavlink.lastHeartbeatAt + 4000;
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-control-silent"]').text()).toBe("mavlinkVehicleSilentNote");
        expect(wrapper.find('[data-testid="mavlink-arm-msp-note"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="mavlink-arm"]').attributes("disabled")).toBe("true");
    });

    it("colours the confirm button by what the action does: a disarm in the air is the dangerous one", async () => {
        heartbeat(true);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const color = () => wrapper.find('[data-testid="mavlink-confirm"]').attributes("color");
        await click(wrapper, "mavlink-disarm");
        expect(color()).toBe("error");
        await click(wrapper, "mavlink-cancel");
        await click(wrapper, "mavlink-rtl");
        expect(color()).toBe("warning");
    });

    it("withdraws a confirmation when another vehicle takes over the link", async () => {
        vi.useFakeTimers();
        heartbeat(true);
        const disarm = vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        control.disarm = disarm;
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        await click(wrapper, "mavlink-disarm");

        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(
            vehicleFrame(
                "HEARTBEAT",
                { type: 2, autopilot: 22, base_mode: MAV_MODE_FLAG.SAFETY_ARMED, custom_mode: 0, system_status: 4 },
                { sysid: 2 },
            ),
        );
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-confirm"]').exists()).toBe(false);
        expect(disarm).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it("withdraws a confirmation when another aircraft returns on the same ids", async () => {
        vi.useFakeTimers();
        heartbeat(true);
        const disarm = vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        control.disarm = disarm;
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        await click(wrapper, "mavlink-disarm");

        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(
            vehicleFrame(
                "HEARTBEAT",
                { type: 2, autopilot: 22, base_mode: MAV_MODE_FLAG.SAFETY_ARMED, custom_mode: 0, system_status: 4 },
                { seq: 1 },
            ),
        );
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-confirm"]').exists()).toBe(false);
        expect(disarm).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it("shows no outcome for a command a vehicle change cancelled", async () => {
        vi.useFakeTimers();
        heartbeat(true);
        let answer!: (result: CommandResult) => void;
        control.disarm = vi.fn(() => new Promise<CommandResult>((resolve) => (answer = resolve)));
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        await click(wrapper, "mavlink-disarm");
        await click(wrapper, "mavlink-confirm");

        transport.receive(
            vehicleFrame(
                "HEARTBEAT",
                { type: 2, autopilot: 3, base_mode: MAV_MODE_FLAG.SAFETY_ARMED, custom_mode: 0, system_status: 4 },
                { seq: 1 },
            ),
        );
        answer({ result: null, resultParam2: 0 });
        await flushPromises();
        expect(wrapper.text()).not.toContain("mavlinkResultNoAnswer");
        vi.useRealTimers();
    });

    it("keeps Disarm and Return to launch available while a mode change waits for its answer", async () => {
        heartbeat(true);
        control.modes = [{ index: 2, name: "Angle", standardMode: 0, customMode: 1, properties: 0 }];
        control.setMode = vi.fn(() => new Promise<CommandResult>(() => {}));
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const disabled = (testId: string) =>
            ((wrapper.findComponent(`[data-testid="${testId}"]`) as VueWrapper).props() as { disabled?: boolean })
                .disabled;
        (wrapper.findComponent('[data-testid="mavlink-mode"]') as VueWrapper).vm.$emit("update:model-value", 1);
        await flushPromises();
        expect(control.setMode).toHaveBeenCalledOnce();
        expect(disabled("mavlink-mode")).toBe(true);
        expect(disabled("mavlink-disarm")).toBeFalsy();
        expect(disabled("mavlink-rtl")).toBeFalsy();
    });

    it("explains a refused arm on a build without remote arming", async () => {
        heartbeat(false);
        control.arm = vi.fn().mockResolvedValue({ result: MAV_RESULT.UNSUPPORTED, resultParam2: 0 });
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        await click(wrapper, "mavlink-arm");
        await click(wrapper, "mavlink-confirm");
        expect(wrapper.text()).toContain("mavlinkArmUnsupported");
    });

    it("says that an MSP connection blocks arming, and warns while the app has one", async () => {
        heartbeat(false);
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();
        const note = () => wrapper.find('[data-testid="mavlink-arm-msp-note"]');
        expect(note().text()).toBe("mavlinkArmMspHelp");

        useConnectionStore().connectionValid = true;
        await flushPromises();
        expect(note().text()).toBe("mavlinkArmMspConnected");

        heartbeat(true);
        await flushPromises();
        expect(note().exists()).toBe(false);
    });

    it("changes mode from the list", async () => {
        heartbeat(false);
        // A new vehicle resets the mode list; let that run before filling it.
        await flushPromises();
        control.modes = [
            { index: 1, name: "Acro", standardMode: 0, customMode: 0, properties: 0 },
            { index: 2, name: "Angle", standardMode: 0, customMode: 1, properties: 0 },
        ];
        const setMode = vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        control.setMode = setMode;
        const wrapper = shallowMount(MavlinkControlPanel, mountOptions);
        await flushPromises();

        (wrapper.findComponent('[data-testid="mavlink-mode"]') as VueWrapper).vm.$emit("update:model-value", 1);
        await flushPromises();
        expect(setMode).toHaveBeenCalledWith(expect.objectContaining({ name: "Angle", customMode: 1 }));
    });
});

describe("MavlinkGuidedPanel", () => {
    let control: ReturnType<typeof useMavlinkControlStore>;
    let mavlink: ReturnType<typeof useMavlinkStore>;
    let transport: FakeTransport;

    beforeEach(async () => {
        setActivePinia(createPinia());
        located.onReady = null;
        transport = new FakeTransport();
        mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        control = useMavlinkControlStore();
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await flushPromises();
    });

    afterEach(async () => {
        await mavlink.disconnect();
    });

    /** Hands the panel a stand-in map and returns a function that clicks it at a position. */
    function readyMap(): (lat: number, lon: number) => void {
        let onClick: ((event: { coordinate: number[] }) => void) | null = null;
        located.onReady!({
            map: { addLayer: vi.fn(), on: (_type: string, fn: typeof onClick) => (onClick = fn) },
            mapView: { setCenter: vi.fn() },
            iconGeometry: { setCoordinates: vi.fn() },
            iconFeature: { setStyle: vi.fn() },
            iconStyleGPS: {},
        });
        return (lat, lon) => onClick!({ coordinate: fromLonLat([lon, lat]) });
    }

    const accepted = () => vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });

    /** A stand-in map whose craft icon and centre can be watched. */
    function watchedMap() {
        const iconFeature = { setStyle: vi.fn() };
        const setCenter = vi.fn();
        const gps = { name: "gps-style" };
        located.onReady!({
            map: { addLayer: vi.fn(), on: vi.fn() },
            mapView: { setCenter },
            iconGeometry: { setCoordinates: vi.fn() },
            iconFeature,
            iconStyleGPS: gps,
        });
        return { iconFeature, setCenter, gps };
    }
    const craftState = (wrapper: ReturnType<typeof shallowMount>) =>
        wrapper.find('[data-testid="mavlink-craft-state"]').text();

    it("shows no craft on the map until the vehicle reports a position with a GPS fix", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const { iconFeature, gps } = watchedMap();
        expect(iconFeature.setStyle).toHaveBeenCalledOnce();
        expect(iconFeature.setStyle).not.toHaveBeenCalledWith(gps);

        // The firmware reports a position without a fix too; that is not where the craft is.
        transport.receive(gpsFixFrame(1));
        transport.receive(positionFrame(0, 0));
        await flushPromises();
        expect(iconFeature.setStyle).not.toHaveBeenCalledWith(gps);
        expect(craftState(wrapper)).toBe("mavlinkCraftNoFix");

        transport.receive(gpsFixFrame(3));
        transport.receive(positionFrame(-33.85, 151.21));
        await flushPromises();
        expect(iconFeature.setStyle).toHaveBeenLastCalledWith(gps);
        expect(craftState(wrapper)).toBe("mavlinkCraftCurrent");
    });

    it("keeps the craft drawn, marked as last known, once its fix is lost", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const { iconFeature, gps } = watchedMap();
        transport.receive(gpsFixFrame(3));
        transport.receive(positionFrame(-33.85, 151.21));
        transport.receive(gpsFixFrame(1));
        transport.receive(positionFrame(0, 0));
        await flushPromises();
        expect(iconFeature.setStyle).toHaveBeenLastCalledWith(gps);
        expect(craftState(wrapper)).toBe("mavlinkCraftLastKnown");
        // The age changes each second, so it is not in the live region that tells the state.
        expect(wrapper.find('[data-testid="mavlink-craft-age"]').text()).toBe("mavlinkCraftAge");
        expect(wrapper.find('output [data-testid="mavlink-craft-age"]').exists()).toBe(false);
    });

    it("centres on another vehicle whose heartbeat and first position arrive together", async () => {
        shallowMount(MavlinkGuidedPanel, mountOptions);
        const { setCenter } = watchedMap();
        transport.receive(gpsFixFrame(3, { seq: 1 }));
        transport.receive(positionFrame(-33.85, 151.21, { seq: 2 }));
        await flushPromises();
        expect(setCenter).toHaveBeenCalledOnce();

        // Another aircraft on the same ids: its heartbeat, fix and first position in one chunk.
        const heartbeat = vehicleFrame(
            "HEARTBEAT",
            { type: 2, autopilot: 3, base_mode: 0, custom_mode: 0, system_status: 3 },
            { seq: 3 },
        );
        transport.receive(chunk(heartbeat, gpsFixFrame(3, { seq: 4 }), positionFrame(51.5, -0.1, { seq: 5 })));
        await flushPromises();
        expect(setCenter).toHaveBeenCalledTimes(2);
        expect(setCenter.mock.calls[1][0]).toEqual(fromLonLat([-0.1, 51.5]));
    });

    it("hides the craft again when the link drops", async () => {
        shallowMount(MavlinkGuidedPanel, mountOptions);
        const { iconFeature, gps } = watchedMap();
        transport.receive(gpsFixFrame(3));
        transport.receive(positionFrame(-33.85, 151.21));
        await flushPromises();
        expect(iconFeature.setStyle).toHaveBeenLastCalledWith(gps);

        transport.drop();
        await flushPromises();
        expect(iconFeature.setStyle).not.toHaveBeenLastCalledWith(gps);
    });

    it("turns off what the reported flight state rules out, and never Pause or Land", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        await flushPromises();
        const disabled = (id: string) => wrapper.find(`[data-testid="mavlink-${id}"]`).attributes("disabled");
        const note = () => wrapper.find('[data-testid="mavlink-flight-state-note"]');
        // Unknown: nothing is ruled out.
        expect([disabled("takeoff"), disabled("goto"), disabled("orbit")]).toEqual(["false", "false", "false"]);
        expect(note().exists()).toBe(false);

        transport.receive(landedFrame(MAV_LANDED_STATE.ON_GROUND));
        await flushPromises();
        expect([disabled("takeoff"), disabled("goto"), disabled("orbit")]).toEqual(["false", "true", "true"]);
        expect(note().text()).toBe("mavlinkGuidedOnGround");
        expect([disabled("pause"), disabled("land")]).toEqual(["false", "false"]);

        transport.receive(landedFrame(MAV_LANDED_STATE.IN_AIR));
        await flushPromises();
        expect([disabled("takeoff"), disabled("goto"), disabled("orbit")]).toEqual(["true", "false", "false"]);
        expect(note().text()).toBe("mavlinkGuidedInAir");
        expect([disabled("pause"), disabled("land")]).toEqual(["false", "false"]);

        // Taking off and landing rule nothing out either.
        transport.receive(landedFrame(MAV_LANDED_STATE.LANDING));
        await flushPromises();
        expect([disabled("takeoff"), disabled("goto"), disabled("orbit")]).toEqual(["false", "false", "false"]);
    });

    it("gives the distance from the craft when confirming a target, and says when it is unknown or old", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        await flushPromises();
        const details = () => wrapper.find('[data-testid="mavlink-guided-details"]').text();

        await click(wrapper, "mavlink-goto");
        expect(details()).toContain("mavlinkGuidedConfirmDistanceUnknown");
        expect(details()).toContain("mavlinkGuidedConfirmAltitude");

        transport.receive(gpsFixFrame(3));
        transport.receive(positionFrame(-33.86, 151.21));
        await flushPromises();
        expect(details()).not.toContain("mavlinkGuidedConfirmDistanceUnknown");
        expect(details()).toContain("mavlinkGuidedConfirmDistance");
        expect(details()).not.toContain("mavlinkGuidedConfirmStalePosition");

        transport.receive(gpsFixFrame(1));
        await flushPromises();
        expect(details()).toContain("mavlinkGuidedConfirmStalePosition");
    });

    it("lists the speed with a target, and the radius with an orbit, as they are sent", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        transport.receive(landedFrame(MAV_LANDED_STATE.IN_AIR));
        await flushPromises();
        const details = () => wrapper.find('[data-testid="mavlink-guided-details"]').text();

        await click(wrapper, "mavlink-goto");
        expect(details()).toMatch(/mavlinkGuidedConfirmSpeed/);
        expect(details()).not.toContain("mavlinkGuidedConfirmRadius");

        await click(wrapper, "mavlink-orbit");
        expect(details()).toMatch(/mavlinkGuidedConfirmRadius/);
        expect(details()).toMatch(/mavlinkGuidedConfirmSpeed/);
    });

    it("warns before starting a mission that was not read, and offers to read it first", async () => {
        const mission = useMavlinkMissionStore();
        const download = vi.fn().mockResolvedValue(true);
        mission.download = download;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        transport.receive(
            vehicleFrame("MISSION_CURRENT", {
                seq: 0,
                total: 2,
                mission_state: MISSION_STATE.NOT_STARTED,
                mission_mode: 0,
                mission_id: 5,
            }),
        );
        await flushPromises();
        await click(wrapper, "mavlink-mission");
        const details = () => wrapper.find('[data-testid="mavlink-guided-details"]').text();
        expect(details()).toContain("mavlinkGuidedMissionUnread");
        expect(details()).toContain("mavlinkGuidedFirstWaypointUnknown");
        await click(wrapper, "mavlink-guided-read-first");
        expect(download).toHaveBeenCalledOnce();

        // Read, and the craft has a fix: the distance to the first waypoint is known, and nothing is in doubt.
        const waypoint = { command: MAV_CMD.NAV_WAYPOINT, frame: 5, param1: 0, param2: 0, param3: 0, param4: 0 };
        mission.items = [
            { ...waypoint, x: -338600000, y: 1512100000, z: 100 },
            { ...waypoint, x: -338700000, y: 1512100000, z: 100 },
        ];
        mission.loadedMissionId = 5;
        transport.receive(gpsFixFrame(3));
        transport.receive(positionFrame(-33.85, 151.21));
        await flushPromises();
        expect(details()).not.toContain("mavlinkGuidedMissionUnread");
        expect(details()).not.toContain("mavlinkGuidedMissionMayDiffer");
        expect(details()).toContain("mavlinkGuidedFirstWaypointDistance");
        expect(wrapper.find('[data-testid="mavlink-guided-read-first"]').exists()).toBe(false);

        // Saved over MSP since: what is shown may not be what would be flown.
        mission.markPossiblyOutdated();
        await flushPromises();
        expect(details()).toContain("mavlinkGuidedMissionMayDiffer");
        expect(wrapper.find('[data-testid="mavlink-guided-read-first"]').exists()).toBe(true);
    });

    it("says why the panel was emptied, until a target is picked again", async () => {
        vi.useFakeTimers();
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const pick = readyMap();
        pick(-33.85, 151.21);
        await flushPromises();
        const cleared = () => wrapper.find('[data-testid="mavlink-guided-cleared"]');
        expect(cleared().exists()).toBe(false);

        await vi.advanceTimersByTimeAsync(3000);
        expect(cleared().exists()).toBe(false);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        await flushPromises();
        expect(cleared().text()).toBe("mavlinkGuidedClearedOtherVehicle");

        pick(-33.85, 151.21);
        await flushPromises();
        expect(cleared().exists()).toBe(false);

        transport.drop();
        await flushPromises();
        expect(cleared().text()).toBe("mavlinkGuidedClearedLinkClosed");
        vi.useRealTimers();
    });

    it("offers to continue only while the vehicle has a paused mission", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const resume = () => wrapper.find('[data-testid="mavlink-resume"]').attributes("disabled");
        const missionState = (state: number) =>
            transport.receive(
                vehicleFrame("MISSION_CURRENT", {
                    seq: 1,
                    total: 3,
                    mission_state: state,
                    mission_mode: 0,
                    mission_id: 0,
                    fence_id: 0,
                    rally_points_id: 0,
                }),
            );
        await flushPromises();
        expect(resume()).toBe("true");
        missionState(MISSION_STATE.ACTIVE);
        await flushPromises();
        expect(resume()).toBe("true");
        missionState(MISSION_STATE.PAUSED);
        await flushPromises();
        expect(resume()).toBe("false");
    });

    it("starts the whole mission, and only when the vehicle has one", async () => {
        const startMission = accepted();
        control.startMission = startMission;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const current = (total: number, state: number) =>
            transport.receive(
                vehicleFrame("MISSION_CURRENT", { seq: 0, total, mission_state: state, mission_mode: 0 }),
            );
        const start = () => wrapper.find('[data-testid="mavlink-mission"]').attributes("disabled");
        await flushPromises();
        expect(start()).toBe("true");
        current(0, MISSION_STATE.NO_MISSION);
        await flushPromises();
        expect(start()).toBe("true");
        current(3, MISSION_STATE.NOT_STARTED);
        await flushPromises();
        expect(start()).toBe("false");

        await click(wrapper, "mavlink-mission");
        await click(wrapper, "mavlink-guided-confirm");
        expect(startMission).toHaveBeenCalledWith(2);
    });

    it("starts no mission when the vehicle reports none while the confirmation is open", async () => {
        const startMission = accepted();
        control.startMission = startMission;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const current = (total: number, state: number) =>
            transport.receive(
                vehicleFrame("MISSION_CURRENT", { seq: 0, total, mission_state: state, mission_mode: 0 }),
            );
        current(3, MISSION_STATE.NOT_STARTED);
        await flushPromises();
        await click(wrapper, "mavlink-mission");
        current(0xffff, MISSION_STATE.NO_MISSION);
        await flushPromises();
        await click(wrapper, "mavlink-guided-confirm");
        expect(startMission).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain("mavlinkGuidedNoMission");
    });

    it("pauses at once, without a confirmation", async () => {
        const pause = accepted();
        control.pause = pause;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        await click(wrapper, "mavlink-pause");
        expect(pause).toHaveBeenCalledOnce();
    });

    it("keeps Pause and Land available while another command waits for its answer", async () => {
        let answer: (result: { result: number }) => void = () => {};
        control.takeoff = vi.fn(
            () => new Promise((resolve) => (answer = resolve)),
        ) as unknown as typeof control.takeoff;
        const pause = accepted();
        control.pause = pause;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const disabled = (testId: string) =>
            ((wrapper.findComponent(`[data-testid="${testId}"]`) as VueWrapper).props() as { disabled?: boolean })
                .disabled;

        await click(wrapper, "mavlink-takeoff");
        await click(wrapper, "mavlink-guided-confirm");
        expect(control.takeoff).toHaveBeenCalledOnce();
        expect(disabled("mavlink-takeoff")).toBe(true);
        expect(disabled("mavlink-pause")).toBe(false);
        expect(disabled("mavlink-land")).toBe(false);

        await click(wrapper, "mavlink-pause");
        expect(pause).toHaveBeenCalledOnce();
        // The first command still waits: the other actions stay off until it is answered.
        expect(disabled("mavlink-takeoff")).toBe(true);
        answer({ result: MAV_RESULT.ACCEPTED });
        await flushPromises();
        expect(disabled("mavlink-takeoff")).toBe(false);
    });

    it("shows the newest command's answer, not a later answer to an older one", async () => {
        let answer: (result: CommandResult) => void = () => {};
        control.takeoff = vi.fn(
            () => new Promise((resolve) => (answer = resolve)),
        ) as unknown as typeof control.takeoff;
        control.pause = vi.fn().mockResolvedValue({ result: MAV_RESULT.DENIED, resultParam2: 0 });
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        await click(wrapper, "mavlink-takeoff");
        await click(wrapper, "mavlink-guided-confirm");
        await click(wrapper, "mavlink-pause");
        await flushPromises();
        expect(wrapper.text()).toContain("mavlinkResultRefused");

        // The take off is answered after the pause: "Done." would read as the pause having worked.
        answer({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        await flushPromises();
        expect(wrapper.text()).toContain("mavlinkResultRefused");
        expect(wrapper.text()).not.toContain("mavlinkResultAccepted");
    });

    it("shows progress on the button whose command waits, and names the command in its outcome", async () => {
        let answer: (result: CommandResult) => void = () => {};
        control.pause = vi.fn(() => new Promise((resolve) => (answer = resolve))) as unknown as typeof control.pause;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const loading = (testId: string) => wrapper.find(`[data-testid="${testId}"]`).attributes("loading");
        await click(wrapper, "mavlink-pause");
        expect(loading("mavlink-pause")).toBe("true");
        expect(loading("mavlink-land")).toBe("false");
        answer({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        await flushPromises();
        expect(loading("mavlink-pause")).toBe("false");
        expect(wrapper.text()).toContain("mavlinkGuidedPause: mavlinkResultAccepted");
    });

    // The speed button is Set speed or Reset speed by its field, which stays on while a command waits.
    it("keeps the progress on the speed button when its field is cleared while Set speed waits", async () => {
        let answer: (result: CommandResult) => void = () => {};
        control.changeSpeed = vi.fn(
            () => new Promise((resolve) => (answer = resolve)),
        ) as unknown as typeof control.changeSpeed;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const loading = () => wrapper.find('[data-testid="mavlink-speed"]').attributes("loading");
        const field = wrapper.findComponent('[aria-label="mavlinkGuidedSpeed"]') as VueWrapper;
        field.vm.$emit("update:modelValue", 7);
        await flushPromises();
        await click(wrapper, "mavlink-speed");
        expect(loading()).toBe("true");
        field.vm.$emit("update:modelValue", null);
        await flushPromises();
        expect(loading()).toBe("true");
        answer({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        await flushPromises();
        expect(loading()).toBe("false");
        expect(wrapper.text()).toContain("mavlinkGuidedSetSpeed: mavlinkResultAccepted");
    });

    it("says why single buttons are off, and one reason alone when nothing can be sent", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        await flushPromises();
        // The list is there only while it has a note.
        const notes = () => {
            const list = wrapper.find('[data-testid="mavlink-guided-notes"]');
            return list.exists() ? list.findAll("li").map((note) => note.text()) : null;
        };
        // No mission on the vehicle, none paused.
        expect(notes()).toContain("mavlinkGuidedResumeNeedsPause");
        expect(notes()).toContain("mavlinkGuidedStartNeedsMission");

        transport.receive(
            vehicleFrame("MISSION_CURRENT", {
                seq: 0,
                total: 2,
                mission_state: MISSION_STATE.PAUSED,
                mission_mode: 0,
            }),
        );
        await flushPromises();
        expect(notes() ?? []).not.toContain("mavlinkGuidedResumeNeedsPause");
        expect(notes() ?? []).not.toContain("mavlinkGuidedStartNeedsMission");
        expect(notes()?.length).not.toBe(0);

        // Silent: the reasons for single buttons give way to the one that covers them all.
        mavlink.now = mavlink.lastHeartbeatAt + 4000;
        await flushPromises();
        expect(notes()).toBeNull();
        expect(wrapper.find('[data-testid="mavlink-guided-blocked"]').text()).toBe("mavlinkVehicleSilentNote");
    });

    it("says that a command was replaced by a newer one, not that the vehicle did not answer", async () => {
        control.goTo = vi.fn().mockResolvedValue({ result: null, resultParam2: 0, superseded: true });
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        await flushPromises();
        await click(wrapper, "mavlink-goto");
        await click(wrapper, "mavlink-guided-confirm");
        await flushPromises();
        expect(wrapper.text()).toContain("mavlinkResultSuperseded");
        expect(wrapper.text()).not.toContain("mavlinkResultNoAnswer");
    });

    it("goes to the clicked point at the set altitude once confirmed", async () => {
        const goTo = accepted();
        control.goTo = goTo;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        expect(wrapper.find('[data-testid="mavlink-goto"]').attributes("disabled")).toBeDefined();

        readyMap()(-33.85, 151.21);
        await flushPromises();
        await click(wrapper, "mavlink-goto");
        expect(goTo).not.toHaveBeenCalled();
        await click(wrapper, "mavlink-guided-confirm");

        expect(goTo).toHaveBeenCalledOnce();
        const [target, speed] = goTo.mock.calls[0];
        expect(target.lat).toBeCloseTo(-33.85, 9);
        expect(target.lon).toBeCloseTo(151.21, 9);
        expect(target.alt).toBe(10);
        expect(speed).toBeNull();
    });

    it("takes a target typed in, without the map", async () => {
        const orbit = accepted();
        control.orbit = orbit;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const typeIn = (testid: string, value: number) =>
            (wrapper.findComponent(`[data-testid="${testid}"]`) as VueWrapper).vm.$emit("update:modelValue", value);
        typeIn("mavlink-guided-lat", -33.85);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-orbit"]').attributes("disabled")).toBeDefined();
        typeIn("mavlink-guided-lon", 151.21);
        await flushPromises();

        await click(wrapper, "mavlink-orbit");
        await click(wrapper, "mavlink-guided-confirm");
        expect(orbit).toHaveBeenCalledOnce();
        expect(orbit.mock.calls[0][0]).toMatchObject({ lat: -33.85, lon: 151.21, alt: 10 });
    });

    it("drops the target when a coordinate field is cleared", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const typeIn = (testid: string, value: number | undefined) =>
            (wrapper.findComponent(`[data-testid="${testid}"]`) as VueWrapper).vm.$emit("update:modelValue", value);
        typeIn("mavlink-guided-lat", 0);
        typeIn("mavlink-guided-lon", 0);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-orbit"]').attributes("disabled")).toBe("false");

        typeIn("mavlink-guided-lat", undefined);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-orbit"]').attributes("disabled")).toBe("true");
    });

    it("drops the target and its values when the link closes", async () => {
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        const field = (label: string) => wrapper.findComponent(`[aria-label="${label}"]`) as VueWrapper;
        readyMap()(-33.85, 151.21);
        field("mavlinkGuidedAltitude").vm.$emit("update:modelValue", 80);
        field("mavlinkGuidedSpeed").vm.$emit("update:modelValue", 7);
        field("mavlinkGuidedOrbitRadius").vm.$emit("update:modelValue", 40);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-goto"]').attributes("disabled")).toBe("false");

        await mavlink.disconnect();
        await flushPromises();
        expect(wrapper.text()).toContain("mavlinkGuidedPickTarget");
        expect(field("mavlinkGuidedAltitude").attributes("modelvalue")).toBe("10");
        expect(field("mavlinkGuidedSpeed").attributes("modelvalue")).toBeUndefined();
        expect(field("mavlinkGuidedOrbitRadius").attributes("modelvalue")).toBe("10");
    });

    it("drops the target when another vehicle takes over the link, and keeps it while one is only silent", async () => {
        vi.useFakeTimers();
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        await flushPromises();

        // Silent, with the link open: the same vehicle may come back.
        await vi.advanceTimersByTimeAsync(3000);
        expect(wrapper.text()).not.toContain("mavlinkGuidedPickTarget");

        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        await flushPromises();
        expect(wrapper.text()).toContain("mavlinkGuidedPickTarget");
        vi.useRealTimers();
    });

    it("keeps a target picked before any vehicle answered", async () => {
        await mavlink.disconnect();
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        readyMap()(-33.85, 151.21);
        await flushPromises();

        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await flushPromises();
        expect(wrapper.text()).not.toContain("mavlinkGuidedPickTarget");
    });

    it("withdraws a guided confirmation when another vehicle takes over the link", async () => {
        vi.useFakeTimers();
        const land = vi.fn().mockResolvedValue({ result: MAV_RESULT.ACCEPTED, resultParam2: 0 });
        control.land = land;
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        await click(wrapper, "mavlink-land");
        expect(wrapper.find('[data-testid="mavlink-guided-confirm"]').exists()).toBe(true);

        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-guided-confirm"]').exists()).toBe(false);
        expect(land).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it("explains a takeoff refused on a build without remote arming", async () => {
        control.takeoff = vi.fn().mockResolvedValue({ result: MAV_RESULT.UNSUPPORTED, resultParam2: 0 });
        const wrapper = shallowMount(MavlinkGuidedPanel, mountOptions);
        await click(wrapper, "mavlink-takeoff");
        await click(wrapper, "mavlink-guided-confirm");
        expect(control.takeoff).toHaveBeenCalledWith(10);
        expect(wrapper.text()).toContain("mavlinkTakeoffUnsupported");
    });
});

describe("MavlinkMissionPanel", () => {
    let mavlink: ReturnType<typeof useMavlinkStore>;
    let mission: ReturnType<typeof useMavlinkMissionStore>;
    let transport: FakeTransport;

    beforeEach(async () => {
        setActivePinia(createPinia());
        flightPlan.waypoints.value = [];
        transport = new FakeTransport();
        mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        mission = useMavlinkMissionStore();
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await flushPromises();
    });

    afterEach(async () => {
        await mavlink.disconnect();
    });

    const planWaypoint = {
        uid: "a",
        latitude: 1,
        longitude: 2,
        altitude: 400,
        speed: 10,
        type: "flyover",
        duration: 0,
        pattern: "orbit",
        order: 0,
    };

    it("uploads the Flight Plan tab's plan once confirmed", async () => {
        flightPlan.waypoints.value = [planWaypoint, { ...planWaypoint, uid: "b", order: 1 }];
        const uploadPlan = vi.fn().mockResolvedValue(null);
        mission.uploadPlan = uploadPlan;
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await click(wrapper, "mavlink-mission-upload");
        expect(uploadPlan).not.toHaveBeenCalled();
        await click(wrapper, "mavlink-mission-confirm");
        expect(uploadPlan).toHaveBeenCalledWith(flightPlan.waypoints.value);
    });

    it("orders its buttons as the tab's toolbar does: clear, read, and the write last", () => {
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const order = wrapper
            .findAll("[data-testid]")
            .map((element) => element.attributes("data-testid"))
            .filter((id) => ["mavlink-mission-read", "mavlink-mission-upload", "mavlink-mission-clear"].includes(id!));
        expect(order).toEqual(["mavlink-mission-clear", "mavlink-mission-read", "mavlink-mission-upload"]);
    });

    it("reads into the editor from the Read action, and asks before replacing waypoints", async () => {
        flightPlan.waypoints.value = [planWaypoint];
        const planRead = useMavlinkPlanReadStore();
        const readIntoEditor = vi.fn().mockResolvedValue(undefined);
        planRead.readIntoEditor = readIntoEditor;
        const confirmRead = vi.fn();
        planRead.confirm = confirmRead;
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await click(wrapper, "mavlink-mission-read");
        expect(readIntoEditor).toHaveBeenCalledOnce();
        expect(wrapper.find('[data-testid="mavlink-plan-replace"]').exists()).toBe(false);

        planRead.question = {
            waypoints: [],
            unreadable: [
                { item: 2, command: MAV_CMD.NAV_WAYPOINT, frame: MAV_FRAME.GLOBAL_RELATIVE_ALT, kind: "frame" },
                { item: 4, command: MAV_CMD.NAV_SET_YAW_SPEED, frame: MAV_FRAME.GLOBAL, kind: "command" },
            ],
        };
        await flushPromises();
        const lines = wrapper.findAll('[data-testid="mavlink-plan-unreadable"] li').map((li) => li.text());
        expect(lines).toEqual(["mavlinkPlanUnreadableFrame", "mavlinkPlanUnreadableCommand"]);
        // What MAVLink never reports is always said.
        expect(wrapper.text()).toContain("mavlinkPlanReadLimits");
        await click(wrapper, "mavlink-plan-replace");
        expect(confirmRead).toHaveBeenCalledOnce();
    });

    it("says what a load without a question brought in and left out, until dismissed", async () => {
        const planRead = useMavlinkPlanReadStore();
        const wrapper = shallowMount(MavlinkPlanLoadedNotice, missionMountOptions);
        expect(wrapper.find('[data-testid="mavlink-plan-loaded"]').exists()).toBe(false);

        // A mission with one item, which cannot be read, loads as a vehicle's first mission.
        mission.items = [
            {
                command: MAV_CMD.NAV_LOITER_UNLIM,
                frame: MAV_FRAME.GLOBAL,
                param1: 0,
                param2: 0,
                param3: 0,
                param4: 0,
                x: 1,
                y: 2,
                z: 3,
            },
        ];
        planRead.considerFirstLoad(false);
        await flushPromises();
        const notice = wrapper.find('[data-testid="mavlink-plan-loaded"]');
        expect(notice.text()).toContain("mavlinkPlanLoaded");
        expect(notice.text()).toContain("mavlinkPlanUnreadableCommand");
        expect(notice.text()).toContain("mavlinkPlanReadLimits");

        await click(wrapper, "mavlink-plan-loaded-dismiss");
        expect(wrapper.find('[data-testid="mavlink-plan-loaded"]').exists()).toBe(false);
    });

    it("labels an altitude by its frame: above sea level, above home, or the frame itself", async () => {
        const waypoint = { command: MAV_CMD.NAV_WAYPOINT, param1: 0, param2: 0, param3: 0, param4: 0, x: 1, y: 2 };
        mission.items = [
            { ...waypoint, frame: MAV_FRAME.GLOBAL, z: 100 },
            { ...waypoint, frame: MAV_FRAME.GLOBAL_RELATIVE_ALT, z: 30 },
            { ...waypoint, frame: MAV_FRAME.GLOBAL_TERRAIN_ALT, z: 20 },
        ];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const rows = wrapper.findAll('[data-testid="mavlink-mission-items"] tbody tr').map((row) => row.text());
        expect(rows[0]).toContain("mavlinkMissionAltitude");
        expect(rows[0]).not.toContain("mavlinkMissionAltitudeHome");
        expect(rows[1]).toContain("mavlinkMissionAltitudeHome");
        expect(rows[2]).toContain("mavlinkMissionAltitudeFrame");
    });

    it("lists before the upload what MAVLink cannot carry, per waypoint", async () => {
        flightPlan.waypoints.value = [planWaypoint, { ...planWaypoint, uid: "b", order: 1 }];
        mission.uploadPlan = vi.fn().mockResolvedValue(null);
        const whole = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await click(whole, "mavlink-mission-upload");
        expect(whole.find('[data-testid="mavlink-mission-confirm"]').exists()).toBe(true);
        expect(whole.find('[data-testid="mavlink-mission-losses"]').exists()).toBe(false);
        whole.unmount();

        flightPlan.waypoints.value = [
            { ...planWaypoint, pattern: "figure8", type: "hold", vertRate: 150 },
            { ...planWaypoint, uid: "b", order: 1, yawBehaviour: "FACE_NEXT" },
            { ...planWaypoint, uid: "c", order: 2, type: "yaw_rate" },
        ];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await click(wrapper, "mavlink-mission-upload");
        const losses = wrapper.findAll('[data-testid="mavlink-mission-losses"] li').map((li) => li.text());
        expect(losses).toEqual([
            "mavlinkMissionLossVertRate",
            "mavlinkMissionLossFigure8",
            "mavlinkMissionLossYawBehaviour",
            "mavlinkMissionLossYawRate",
        ]);
        // Clear changes nothing of the plan, so it lists nothing.
        await click(wrapper, "mavlink-mission-clear");
        expect(wrapper.find('[data-testid="mavlink-mission-losses"]').exists()).toBe(false);
    });

    it("disables the mission actions, with a reason, for a vehicle that reports no mission support", async () => {
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        // Unknown until AUTOPILOT_VERSION arrives: a lossy radio can lose it, so nothing is disabled yet.
        expect(wrapper.find('[data-testid="mavlink-mission-read"]').attributes("disabled")).toBe("false");
        expect(wrapper.find('[data-testid="mavlink-mission-unsupported"]').exists()).toBe(false);

        transport.receive(
            vehicleFrame("AUTOPILOT_VERSION", {
                ...autopilotVersionFields(),
                capabilities: BigInt(MAV_PROTOCOL_CAPABILITY.MAVLINK2),
            }),
        );
        await flushPromises();
        for (const action of ["read", "upload", "clear"]) {
            expect(wrapper.find(`[data-testid="mavlink-mission-${action}"]`).attributes("disabled")).toBe("true");
        }
        expect(wrapper.find('[data-testid="mavlink-mission-unsupported"]').exists()).toBe(true);
    });

    it("keeps the mission actions for a vehicle that reports mission support", async () => {
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        transport.receive(
            vehicleFrame("AUTOPILOT_VERSION", {
                ...autopilotVersionFields(),
                capabilities: BigInt(MAV_PROTOCOL_CAPABILITY.MAVLINK2 | MAV_PROTOCOL_CAPABILITY.MISSION_INT),
            }),
        );
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-read"]').attributes("disabled")).toBe("false");
        expect(wrapper.find('[data-testid="mavlink-mission-unsupported"]').exists()).toBe(false);
    });

    it("lists what the vehicle did not keep, numbered as in the Flight Plan tab", async () => {
        mission.lastUpload = {
            result: MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED,
            losses: [{ waypoint: 0, kind: "figure8" }],
            differences: [
                { waypoint: 1, kind: "flyover" },
                { waypoint: 2, kind: "speed" },
            ],
            verified: true,
            missionId: 0,
        };
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const report = wrapper.find('[data-testid="mavlink-mission-report"]').text();
        expect(report).toContain("mavlinkMissionUploaded");
        expect(report).toContain("mavlinkMissionLossFigure8");
        expect(report).toContain("mavlinkMissionDiffFlyover");
        expect(report).toContain("mavlinkMissionDiffSpeed");
    });

    it("says a plan MAVLink can carry none of was not sent, not that the vehicle didn't answer", async () => {
        mission.lastUpload = {
            result: null,
            empty: true,
            losses: [{ waypoint: 0, kind: "yaw_rate" }],
            differences: [],
            verified: false,
            missionId: 0,
        };
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const report = wrapper.find('[data-testid="mavlink-mission-report"]').text();
        expect(report).toContain("mavlinkMissionNothingToSend");
        expect(report).toContain("mavlinkMissionLossYawRate");
        expect(report).not.toContain("mavlinkResultNoAnswer");
    });

    it("warns when the vehicle's mission changed since it was read", async () => {
        mission.items = [];
        mission.loadedMissionId = 5;
        transport.receive(
            vehicleFrame("MISSION_CURRENT", { seq: 0, total: 0, mission_state: 0, mission_mode: 0, mission_id: 6 }),
        );
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-notice-stale"]').exists()).toBe(true);
    });

    it("says the mission may be outdated after a save over MSP, and that no id would show it", async () => {
        const waypoint = { command: MAV_CMD.NAV_WAYPOINT, frame: 5, param1: 0, param2: 0, param3: 0, param4: 0 };
        mission.items = [{ ...waypoint, x: 1, y: 2, z: 100 }];
        mission.loadedMissionId = 5;
        transport.receive(
            vehicleFrame("MISSION_CURRENT", { seq: 0, total: 1, mission_state: 0, mission_mode: 0, mission_id: 5 }),
        );
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const notice = (reason: string) => wrapper.find(`[data-testid="mavlink-mission-notice-${reason}"]`).exists();
        expect(wrapper.find('[data-testid="mavlink-mission-notice"]').exists()).toBe(false);

        mission.markPossiblyOutdated();
        await flushPromises();
        expect(notice("outdated")).toBe(true);
        expect(notice("noId")).toBe(false);

        // A vehicle without mission ids: only the item count could show a change.
        mission.loadedMissionId = 0;
        transport.receive(vehicleFrame("MISSION_CURRENT", { seq: 0, total: 1, mission_state: 0, mission_mode: 0 }));
        await flushPromises();
        expect(notice("stale")).toBe(false);
        expect(notice("noId")).toBe(true);
    });

    it("asks to pause first instead of confirming a change to the mission being flown", async () => {
        flightPlan.waypoints.value = [planWaypoint];
        const uploadPlan = vi.fn().mockResolvedValue(null);
        mission.uploadPlan = uploadPlan;
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const state = (missionState: number) =>
            transport.receive(
                vehicleFrame("MISSION_CURRENT", { seq: 0, total: 2, mission_state: missionState, mission_mode: 0 }),
            );
        state(MISSION_STATE.ACTIVE);
        await flushPromises();
        await click(wrapper, "mavlink-mission-upload");
        expect(wrapper.find('[data-testid="mavlink-mission-pause-first"]').exists()).toBe(true);
        expect(wrapper.find('[data-testid="mavlink-mission-confirm"]').exists()).toBe(false);

        // Paused while the dialog is open: it can be confirmed, with what that does to the paused mission.
        state(MISSION_STATE.PAUSED);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-pause-first"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="mavlink-mission-paused-note"]').text()).toBe(
            "mavlinkMissionUploadPausedNote",
        );
        await click(wrapper, "mavlink-mission-confirm");
        expect(uploadPlan).toHaveBeenCalledOnce();
    });

    it("withdraws an upload confirmation when another vehicle takes over the link", async () => {
        vi.useFakeTimers();
        flightPlan.waypoints.value = [planWaypoint];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await click(wrapper, "mavlink-mission-upload");
        expect(wrapper.find('[data-testid="mavlink-mission-confirm"]').exists()).toBe(true);

        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-confirm"]').exists()).toBe(false);
        vi.useRealTimers();
    });

    it("names a waypoint fly-over or fly-by from its pass radius", async () => {
        const waypoint = { command: MAV_CMD.NAV_WAYPOINT, frame: 5, param1: 0, param2: 0, param4: 0, x: 1, y: 2 };
        mission.items = [
            { ...waypoint, param3: 0, z: 100 },
            { ...waypoint, param3: 5, z: 100 },
        ];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const rows = wrapper.findAll('[data-testid="mavlink-mission-items"] tbody tr').map((row) => row.text());
        expect(rows[0]).toContain("flightPlanTypeFlyover");
        expect(rows[1]).toContain("flightPlanTypeFlyby");
    });

    it("lists a return to the default speed and a return to launch in words", async () => {
        const item = { frame: MAV_FRAME.MISSION, param1: 1, param3: -1, param4: 0, x: 0, y: 0, z: 0 };
        mission.items = [
            { ...item, command: MAV_CMD.DO_CHANGE_SPEED, param2: 4 },
            { ...item, command: MAV_CMD.DO_CHANGE_SPEED, param2: -2 },
            { ...item, command: MAV_CMD.DO_CHANGE_SPEED, param2: -1 },
            { ...item, command: MAV_CMD.NAV_RETURN_TO_LAUNCH, param1: 0, param2: 0 },
        ];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        const rows = wrapper.findAll('[data-testid="mavlink-mission-items"] tbody tr').map((row) => row.text());
        expect(rows[0]).toContain("mavlinkMissionSpeedValue");
        expect(rows[1]).toContain("mavlinkMissionSpeedDefault");
        expect(rows[1]).not.toContain("mavlinkMissionSpeedValue");
        expect(rows[2]).toContain("mavlinkMissionSpeedKeep");
        expect(rows[3]).toContain("flightPlanTypeRtl");
        expect(rows[3]).not.toContain("NAV_RETURN_TO_LAUNCH");
    });

    it("says what came of a clear, a refusal included", async () => {
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const report = () => wrapper.find('[data-testid="mavlink-mission-clear-report"]');
        expect(report().exists()).toBe(false);
        mission.lastClear = { result: MAV_MISSION_RESULT.MAV_MISSION_DENIED, missionId: 0 };
        await flushPromises();
        expect(report().text()).toBe("mavlinkMissionDenied");
        expect(report().classes()).toContain("text-error");
        mission.lastClear = { result: null, missionId: 0 };
        await flushPromises();
        expect(report().text()).toBe("mavlinkResultNoAnswer");
        mission.lastClear = { result: MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED, missionId: 0 };
        await flushPromises();
        expect(report().text()).toBe("mavlinkMissionCleared");
        expect(report().classes()).not.toContain("text-error");
    });

    it("says why no transfer can start: the plan is written over USB/MSP, or the vehicle is silent", async () => {
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const note = () => wrapper.find('[data-testid="mavlink-mission-unavailable"]');
        expect(note().exists()).toBe(false);
        await wrapper.setProps({ mspBusy: true });
        expect(note().text()).toBe("mavlinkMissionMspBusy");
        mavlink.now = mavlink.lastHeartbeatAt + 4000;
        await flushPromises();
        expect(note().text()).toBe("mavlinkVehicleSilentNote");
    });

    it("words and colours the confirmation by its action, and only closes when there is nothing to confirm", async () => {
        flightPlan.waypoints.value = [planWaypoint];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const title = () => wrapper.findAllComponents(DialogStub)[0]!.props("title");
        const button = (name: string) => wrapper.find(`[data-testid="mavlink-mission-${name}"]`);

        await click(wrapper, "mavlink-mission-clear");
        expect(title()).toBe("mavlinkMissionClearTitle");
        expect(button("confirm").attributes("color")).toBe("error");
        expect(button("cancel").text()).toBe("cancel");
        await click(wrapper, "mavlink-mission-cancel");
        // Closing, the dialog keeps the wording of what it asked.
        expect(title()).toBe("mavlinkMissionClearTitle");

        await click(wrapper, "mavlink-mission-upload");
        expect(title()).toBe("mavlinkMissionUploadTitle");
        // In the colour of the button that asked, as every confirmation in the tab.
        expect(button("confirm").attributes("color")).toBe("primary");

        transport.receive(
            vehicleFrame("MISSION_CURRENT", {
                seq: 0,
                total: 2,
                mission_state: MISSION_STATE.ACTIVE,
                mission_mode: 0,
            }),
        );
        await flushPromises();
        expect(button("confirm").exists()).toBe(false);
        expect(button("cancel").text()).toBe("close");
    });

    it("shows a delay to the tenth of a second it is stored in", async () => {
        mission.items = [
            {
                command: MAV_CMD.NAV_DELAY,
                frame: MAV_FRAME.MISSION,
                param1: 2.5,
                param2: 0,
                param3: 0,
                param4: 0,
                x: 0,
                y: 0,
                z: 0,
            },
        ];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-items"] tbody tr').text()).toContain(
            "mavlinkMissionSeconds:2.5",
        );
    });

    it("brings the notice of a load into view, which appears above where the read was asked for", async () => {
        const planRead = useMavlinkPlanReadStore();
        const scrollIntoView = vi.fn();
        const original = HTMLElement.prototype.scrollIntoView;
        HTMLElement.prototype.scrollIntoView = scrollIntoView;
        try {
            shallowMount(MavlinkPlanLoadedNotice, missionMountOptions);
            mission.items = [
                {
                    command: MAV_CMD.NAV_LOITER_UNLIM,
                    frame: MAV_FRAME.GLOBAL,
                    param1: 0,
                    param2: 0,
                    param3: 0,
                    param4: 0,
                    x: 1,
                    y: 2,
                    z: 3,
                },
            ];
            planRead.considerFirstLoad(false);
            await flushPromises();
            expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
        } finally {
            HTMLElement.prototype.scrollIntoView = original;
        }
    });

    it("starts no transfer while the plan is written over USB/MSP, or while the vehicle is silent", async () => {
        flightPlan.waypoints.value = [planWaypoint];
        const disabledIn = (wrapper: VueWrapper) =>
            ["read", "upload", "clear"].map((action) =>
                wrapper.find(`[data-testid="mavlink-mission-${action}"]`).attributes("disabled"),
            );
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        expect(disabledIn(wrapper)).toEqual(["false", "false", "false"]);
        await wrapper.setProps({ mspBusy: true });
        expect(disabledIn(wrapper)).toEqual(["true", "true", "true"]);
        await wrapper.setProps({ mspBusy: false });
        expect(disabledIn(wrapper)).toEqual(["false", "false", "false"]);

        // No heartbeat for more than three seconds.
        mavlink.now = mavlink.lastHeartbeatAt + 4000;
        await flushPromises();
        expect(mavlink.vehicleAlive).toBe(false);
        expect(disabledIn(wrapper)).toEqual(["true", "true", "true"]);
    });

    it("shows which transfer runs: a read does not spin Upload, an upload does not spin Read", async () => {
        flightPlan.waypoints.value = [planWaypoint];
        const wrapper = shallowMount(MavlinkMissionPanel, missionMountOptions);
        const loading = (action: string) =>
            wrapper.find(`[data-testid="mavlink-mission-${action}"]`).attributes("loading");
        expect([loading("read"), loading("upload"), loading("clear")]).toEqual(["false", "false", "false"]);
        const upload = mission.uploadPlan([planWaypoint]);
        await flushPromises();
        expect([loading("read"), loading("upload"), loading("clear")]).toEqual(["false", "true", "false"]);
        await mavlink.disconnect();
        await upload;
    });
});

describe("MavlinkVehicleMission", () => {
    let mavlink: ReturnType<typeof useMavlinkStore>;
    let mission: ReturnType<typeof useMavlinkMissionStore>;
    let transport: FakeTransport;
    const options = {
        global: { ...mountOptions.global, stubs: { MavlinkMissionList: true, MavlinkMissionNotice: false } },
    };
    const waypoint = { command: MAV_CMD.NAV_WAYPOINT, frame: 5, param1: 0, param2: 0, param3: 0, param4: 0, z: 100 };
    const current = (seq: number, missionId: number, state: number = MISSION_STATE.ACTIVE) =>
        transport.receive(
            vehicleFrame("MISSION_CURRENT", {
                seq,
                total: 2,
                mission_state: state,
                mission_mode: 0,
                mission_id: missionId,
            }),
        );

    beforeEach(async () => {
        setActivePinia(createPinia());
        transport = new FakeTransport();
        mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        mission = useMavlinkMissionStore();
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        await flushPromises();
    });

    afterEach(async () => {
        await mavlink.disconnect();
    });

    it("offers the read for a mission never read, and says when the one listed was read", async () => {
        const download = vi.fn().mockResolvedValue(true);
        mission.download = download;
        const wrapper = shallowMount(MavlinkVehicleMission, options);
        expect(wrapper.find('[data-testid="mavlink-mission-read-at"]').exists()).toBe(false);
        await click(wrapper, "mavlink-vehicle-mission-read");
        expect(download).toHaveBeenCalledOnce();

        mission.items = [
            { ...waypoint, x: 1, y: 2 },
            { ...waypoint, x: 3, y: 4 },
        ];
        mission.readAt = Date.now();
        mission.loadedMissionId = 5;
        await flushPromises();
        expect(wrapper.find('[data-testid="mavlink-mission-read-at"]').text()).toBe("mavlinkMissionAsLastRead");
        expect(wrapper.find('[data-testid="mavlink-vehicle-mission-read"]').exists()).toBe(false);
    });

    it("names the item being flown, and not one outside the mission listed", async () => {
        mission.items = [
            { ...waypoint, x: 1, y: 2 },
            { ...waypoint, x: 3, y: 4 },
        ];
        mission.loadedMissionId = 5;
        // The mission list says it, in the Fly view and in Plan.
        const wrapper = shallowMount(MavlinkVehicleMission, {
            global: { ...mountOptions.global, stubs: { MavlinkMissionList: false, MavlinkMissionNotice: false } },
        });
        const item = () => wrapper.find('[data-testid="mavlink-mission-current"]');
        expect(item().exists()).toBe(false);
        expect(wrapper.findAll('[data-testid="mavlink-mission-items"] tbody tr')).toHaveLength(2);
        current(1, 5);
        await flushPromises();
        expect(item().text()).toBe("mavlinkMissionCurrentItem");
        // Announced as it changes while the mission is flown; after a read or an upload the vehicle
        // reports the item anew, which is no news of the flight.
        expect(item().element.tagName).toBe("OUTPUT");
        current(1, 5, MISSION_STATE.NOT_STARTED);
        await flushPromises();
        expect(item().element.tagName).toBe("P");
        // The list stays under the line that names its current item.
        expect(wrapper.findAll('[data-testid="mavlink-mission-items"] tbody tr')).toHaveLength(2);
        current(4, 5);
        await flushPromises();
        expect(item().exists()).toBe(false);
    });

    it("says the listed mission changed on the vehicle or could not be read, with the read beside it", async () => {
        mission.items = [{ ...waypoint, x: 1, y: 2 }];
        mission.loadedMissionId = 5;
        const download = vi.fn().mockResolvedValue(true);
        mission.download = download;
        current(0, 5);
        const wrapper = shallowMount(MavlinkVehicleMission, options);
        const notice = (reason: string) => wrapper.find(`[data-testid="mavlink-mission-notice-${reason}"]`).exists();
        expect(wrapper.find('[data-testid="mavlink-mission-notice"]').exists()).toBe(false);

        current(0, 6);
        await flushPromises();
        expect(notice("stale")).toBe(true);
        await click(wrapper, "mavlink-mission-notice-read");
        expect(download).toHaveBeenCalledOnce();

        mission.readFailed = true;
        await flushPromises();
        expect(notice("failed")).toBe(true);
    });
});
