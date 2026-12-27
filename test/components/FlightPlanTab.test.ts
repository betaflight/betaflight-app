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
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, nextTick, reactive } from "vue";
import { createPinia, setActivePinia } from "pinia";
import MSPCodes from "@/js/msp/MSPCodes";

const connectionState = reactive({ connectionValid: true });
const buildOptionsState = reactive({ hasFlightPlan: true });
const sendCliCommandMock = vi.fn();
const mspPromiseMock = vi.fn();
const scheduleReconnectMock = vi.fn();

vi.mock("@/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));
vi.mock("@/js/msp", () => ({
    default: { send_cli_command: sendCliCommandMock, promise: mspPromiseMock },
}));
vi.mock("@/js/msp/armedState", () => ({ readArmed: async () => false }));
vi.mock("@/js/connection_session", () => ({
    prepareRebootReconnect: () => ({ schedule: scheduleReconnectMock, cancel: vi.fn() }),
}));
vi.mock("@/stores/connection", () => ({ useConnectionStore: () => connectionState }));
vi.mock("@/composables/useBuildOptions", () => ({
    useBuildOptions: () => ({
        hasBuildOption: (opt: string) => opt === "USE_FLIGHT_PLAN" && buildOptionsState.hasFlightPlan,
    }),
}));
vi.mock("@/components/tabs/FlightPlan/FlightPlanMap.vue", () => ({
    default: { template: "<div />" },
}));
vi.mock("@/components/tabs/FlightPlan/ElevationProfile.vue", () => ({
    default: { template: "<div />" },
}));

/** What the tab gives the automatic mission read; the read itself has its own tests. */
const autoReadOptions: { planWriteBusy?: { value: boolean } } = {};
vi.mock("@/composables/useMavlinkMissionAutoRead", () => ({
    useMavlinkMissionAutoRead: (options: { planWriteBusy: { value: boolean } }) => {
        autoReadOptions.planWriteBusy = options.planWriteBusy;
    },
}));

const DialogStub = defineComponent({
    props: ["modelValue", "title"],
    emits: ["update:modelValue"],
    template: `<div v-if="modelValue" class="dialog" :data-title="title"><slot /><slot name="footer" /></div>`,
});
const ButtonStub = defineComponent({
    props: ["disabled", "loading"],
    emits: ["click"],
    template: `<button :disabled="disabled" @click="$emit('click')"><slot /></button>`,
});

/** The view switch: one button per view, as the tabs it stands for. */
const SubtabNavStub = defineComponent({
    props: ["items", "modelValue"],
    emits: ["update:modelValue"],
    template: `<div class="views"><button v-for="item in items" :key="item.value" :data-view="item.value" @click="$emit('update:modelValue', item.value)">{{ item.label }}</button></div>`,
});
/** Counts its mounts, to show that a view is built once and kept. */
const guidedMounts = { count: 0 };
const GuidedStub = defineComponent({
    setup() {
        guidedMounts.count++;
        return {};
    },
    template: `<div class="guided" />`,
});

async function mountTab({ withGlobalDialog = false } = {}) {
    vi.resetModules();
    setActivePinia(createPinia());
    const { useFlightPlan } = await import("@/composables/useFlightPlan");
    const { default: FlightPlanTab } = await import("@/components/tabs/FlightPlanTab.vue");

    const { useDialogStore } = await import("@/stores/dialog");

    const plan = useFlightPlan();
    plan.addWaypoint({ latitude: 52.1, longitude: 5.1, altitude: 100, speed: 10, type: "flyover" });

    const dialogStore = useDialogStore();
    if (withGlobalDialog) {
        dialogStore.open("ReportProblemsDialog", { problems: [] });
    }

    const wrapper = mount(FlightPlanTab, {
        global: {
            mocks: { $t: (key: string) => key },
            stubs: {
                BaseTab: defineComponent({ template: "<div><slot /></div>" }),
                WikiButton: true,
                FlightPlanMap: true,
                WaypointList: true,
                WaypointEditor: true,
                ElevationProfile: true,
                SubtabNav: SubtabNavStub,
                UiBox: true,
                MavlinkLinkPanel: true,
                MavlinkMissionPanel: true,
                MavlinkVehicleMission: true,
                MavlinkGuidedPanel: GuidedStub,
                MavlinkControlPanel: true,
                MavlinkTelemetryPanel: true,
                MavlinkStatusPanel: true,
                MavlinkParamsPanel: true,
                Dialog: DialogStub,
                UButton: ButtonStub,
            },
        },
    });
    await flushPromises();
    return { wrapper, plan, dialogStore };
}

async function triggerClearConfirm(wrapper: ReturnType<typeof mount>) {
    const clearButton = wrapper
        .findAll(".content_toolbar button")
        .find((b) => b.text().trim() === "flightPlanClearPlan");
    expect(clearButton).toBeDefined();
    await clearButton!.trigger("click");
    const confirmButton = wrapper
        .findAll('.dialog[data-title="flightPlanClearTitle"] button')
        .find((b) => b.text().trim() === "flightPlanClearPlan");
    expect(confirmButton).toBeDefined();
    await confirmButton!.trigger("click");
    await flushPromises();
}

describe("FlightPlanTab clear flow", () => {
    beforeEach(() => {
        localStorage.clear();
        connectionState.connectionValid = true;
        buildOptionsState.hasFlightPlan = true;
        sendCliCommandMock.mockReset();
        mspPromiseMock.mockReset().mockResolvedValue({ unsupported: 0 });
        scheduleReconnectMock.mockReset();
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("keeps local plan and localStorage when FC clear fails", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["###ERROR IN waypoint: FAILED"], null);
        });

        const { wrapper, plan } = await mountTab();
        expect(plan.waypoints.value).toHaveLength(1);

        await triggerClearConfirm(wrapper);

        expect(sendCliCommandMock).toHaveBeenCalledWith("waypoint clear", expect.any(Function), { timeoutMs: 2000 });
        // The FC goes back to its stored plan, so nothing may be saved.
        expect(sendCliCommandMock).toHaveBeenCalledWith("exit", expect.any(Function), expect.anything());
        expect(mspPromiseMock).not.toHaveBeenCalled();
        expect(plan.waypoints.value).toHaveLength(1);
        const stored = JSON.parse(localStorage.getItem("flightPlans") ?? "{}");
        expect(stored.flightPlans?.currentPlan?.waypoints).toHaveLength(1);
        wrapper.unmount();
    });

    it("marks the mission read over MAVLink as possibly outdated after a clear on the FC, also a failed one", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["###ERROR IN waypoint: FAILED"], null);
        });
        const { wrapper } = await mountTab();
        const { useMavlinkMissionStore } = await import("@/stores/mavlinkMission");
        const mission = useMavlinkMissionStore();
        expect(mission.possiblyOutdated).toBe(false);

        await triggerClearConfirm(wrapper);
        expect(mission.possiblyOutdated).toBe(true);
        wrapper.unmount();
    });

    it("marks it before the save is over for the automatic read, which then answers for the written plan", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["###ERROR IN waypoint: FAILED"], null);
        });
        const { wrapper } = await mountTab();
        const { useMavlinkMissionStore } = await import("@/stores/mavlinkMission");
        const { watch } = await import("vue");
        const mission = useMavlinkMissionStore();
        const planWriteBusy = autoReadOptions.planWriteBusy;
        expect(planWriteBusy?.value).toBe(false);
        const markedWhenOver: boolean[] = [];
        watch(
            () => planWriteBusy?.value,
            (busy) => {
                if (!busy) {
                    markedWhenOver.push(mission.possiblyOutdated);
                }
            },
            { flush: "sync" },
        );

        await triggerClearConfirm(wrapper);
        expect(markedWhenOver).toEqual([true]);
        wrapper.unmount();
    });

    it("considers a vehicle's first mission for the editor when a read completes, telling whether MSP is connected", async () => {
        const { wrapper } = await mountTab();
        const { useMavlinkMissionStore } = await import("@/stores/mavlinkMission");
        const { useMavlinkPlanReadStore } = await import("@/stores/mavlinkPlanRead");
        const consider = vi.fn();
        useMavlinkPlanReadStore().considerFirstLoad = consider;
        expect(consider).not.toHaveBeenCalled();

        useMavlinkMissionStore().readAt = Date.now();
        await flushPromises();
        expect(consider).toHaveBeenCalledExactlyOnceWith(true);
        wrapper.unmount();
    });

    it("clears local plan after FC clear succeeds", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["ok"], null);
        });

        const { wrapper, plan } = await mountTab();
        expect(plan.waypoints.value).toHaveLength(1);

        await triggerClearConfirm(wrapper);

        expect(sendCliCommandMock).toHaveBeenCalledWith("waypoint clear", expect.any(Function), { timeoutMs: 2000 });
        expect(mspPromiseMock).toHaveBeenCalledWith(MSPCodes.MSP_EEPROM_WRITE);
        expect(scheduleReconnectMock).not.toHaveBeenCalled();
        expect(plan.waypoints.value).toHaveLength(0);
        const stored = JSON.parse(localStorage.getItem("flightPlans") ?? "{}");
        expect(stored.flightPlans?.currentPlan?.waypoints).toHaveLength(0);
        wrapper.unmount();
    });

    it("preserves waypoints added while FC clear is pending", async () => {
        let resolveClear: (() => void) | undefined;
        sendCliCommandMock.mockImplementation((cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            if (cmd === "waypoint clear") {
                resolveClear = () => cb?.(["ok"], null);
                return;
            }
            const err = Object.assign(new Error("Connection closed"), { connectionClosed: true });
            cb?.([], err);
        });

        const { wrapper, plan } = await mountTab();
        expect(plan.waypoints.value).toHaveLength(1);

        const clearButton = wrapper
            .findAll(".content_toolbar button")
            .find((b) => b.text().trim() === "flightPlanClearPlan");
        await clearButton!.trigger("click");
        const confirmButton = wrapper
            .findAll('.dialog[data-title="flightPlanClearTitle"] button')
            .find((b) => b.text().trim() === "flightPlanClearPlan");
        await confirmButton!.trigger("click");

        // User adds a new waypoint while the FC clear command is still in flight
        plan.addWaypoint({ latitude: 52.5, longitude: 5.5, altitude: 150, speed: 12, type: "flyover" });
        expect(plan.waypoints.value).toHaveLength(2);

        resolveClear?.();
        await flushPromises();

        expect(plan.waypoints.value).toHaveLength(1);
        expect(plan.waypoints.value[0].latitude).toBe(52.5);
        expect(plan.waypoints.value[0].order).toBe(0);
        const stored = JSON.parse(localStorage.getItem("flightPlans") ?? "{}");
        expect(stored.flightPlans?.currentPlan?.waypoints).toHaveLength(1);
        expect(stored.flightPlans?.currentPlan?.waypoints[0].latitude).toBe(52.5);
        wrapper.unmount();
    });

    it("clears local plan directly when disconnected", async () => {
        connectionState.connectionValid = false;

        const { wrapper, plan } = await mountTab();
        expect(plan.waypoints.value).toHaveLength(1);

        await triggerClearConfirm(wrapper);

        expect(sendCliCommandMock).not.toHaveBeenCalled();
        expect(plan.waypoints.value).toHaveLength(0);
        wrapper.unmount();
    });

    it("renders localised none pattern label for a HOLD waypoint in WaypointList", async () => {
        vi.resetModules();
        setActivePinia(createPinia());
        const { useFlightPlan } = await import("@/composables/useFlightPlan");
        const { default: WaypointList } = await import("@/components/tabs/FlightPlan/WaypointList.vue");

        const plan = useFlightPlan();
        plan.addWaypoint({
            latitude: 52.1,
            longitude: 5.1,
            altitude: 100,
            speed: 10,
            type: "hold",
            duration: 1,
            pattern: "none",
        });

        const wrapper = mount(WaypointList, {
            global: {
                mocks: { $t: (key: string) => key },
                stubs: {
                    UiBox: defineComponent({ template: "<div><slot /></div>" }),
                    Dialog: DialogStub,
                    UButton: ButtonStub,
                },
            },
        });
        await flushPromises();

        expect(wrapper.find(".hold-details").text()).toContain("flightPlanPatternNone");
        wrapper.unmount();
    });
});

// After a connect, the problems report can be open when the tab mounts. The load prompt must not
// open over it.
describe("FlightPlanTab load prompt", () => {
    const loadPromptShown = (wrapper: ReturnType<typeof mount>) =>
        wrapper.find('.dialog[data-title="flightPlanLoadPromptTitle"]').exists();

    beforeEach(() => {
        localStorage.clear();
        connectionState.connectionValid = true;
        buildOptionsState.hasFlightPlan = true;
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    it("waits while a global dialog is open, and shows when it closes", async () => {
        const { wrapper, dialogStore } = await mountTab({ withGlobalDialog: true });
        expect(loadPromptShown(wrapper)).toBe(false);

        dialogStore.close();
        await nextTick();

        expect(loadPromptShown(wrapper)).toBe(true);
        wrapper.unmount();
    });

    // A global dialog that opens later hides the prompt. The prompt stays pending and shows again.
    it("shows at once with no global dialog, hides while a later one is open, and shows again", async () => {
        const { wrapper, dialogStore } = await mountTab();
        expect(loadPromptShown(wrapper)).toBe(true);

        dialogStore.open("WaitDialog");
        await nextTick();
        expect(loadPromptShown(wrapper)).toBe(false);

        dialogStore.close();
        await nextTick();
        expect(loadPromptShown(wrapper)).toBe(true);
        wrapper.unmount();
    });
});

describe("FlightPlanTab views", () => {
    const planView = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="flight-plan-view-plan"]');
    const flyView = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="flight-plan-view-fly"]');
    const show = async (wrapper: ReturnType<typeof mount>, view: string) => {
        await wrapper.find(`.views [data-view="${view}"]`).trigger("click");
        await nextTick();
    };

    beforeEach(() => {
        localStorage.clear();
        connectionState.connectionValid = false;
        buildOptionsState.hasFlightPlan = true;
        guidedMounts.count = 0;
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    it("opens in Plan, with the Fly view and its map not built yet", async () => {
        const { wrapper } = await mountTab();
        expect(planView(wrapper).isVisible()).toBe(true);
        expect(flyView(wrapper).exists()).toBe(false);
        expect(guidedMounts.count).toBe(0);
        expect(wrapper.find(".content_toolbar").exists()).toBe(true);
        wrapper.unmount();
    });

    it("keeps both views mounted across a change of view, and shows one", async () => {
        const { wrapper } = await mountTab();
        const plan = planView(wrapper).element;

        await show(wrapper, "fly");
        expect(flyView(wrapper).attributes("style") ?? "").not.toContain("display: none");
        expect(planView(wrapper).attributes("style")).toContain("display: none");
        expect(planView(wrapper).element).toBe(plan);

        await show(wrapper, "plan");
        expect(planView(wrapper).attributes("style") ?? "").not.toContain("display: none");
        expect(flyView(wrapper).attributes("style")).toContain("display: none");

        await show(wrapper, "fly");
        expect(guidedMounts.count).toBe(1);
        wrapper.unmount();
    });

    it("offers the MSP transfer in Plan only", async () => {
        const { wrapper } = await mountTab();
        await show(wrapper, "fly");
        expect(wrapper.find(".content_toolbar").exists()).toBe(false);
        await show(wrapper, "plan");
        expect(wrapper.find(".content_toolbar").exists()).toBe(true);
        wrapper.unmount();
    });

    it("names each view for assistive technology", async () => {
        const { wrapper } = await mountTab();
        await show(wrapper, "fly");
        const panels = wrapper.findAll('[role="tabpanel"]');
        expect(panels.map((panel) => panel.attributes("aria-label"))).toEqual([
            "flightPlanViewPlan",
            "flightPlanViewFly",
        ]);
        wrapper.unmount();
    });

    it("hosts the MAVLink link and settings outside the views, and the mission panel in Plan", async () => {
        const { wrapper } = await mountTab();
        const inPlan = (name: string) => planView(wrapper).find(name).exists();
        expect(wrapper.find("mavlink-link-panel-stub").exists()).toBe(true);
        expect(wrapper.find("mavlink-params-panel-stub").exists()).toBe(true);
        expect(inPlan("mavlink-link-panel-stub")).toBe(false);
        expect(inPlan("mavlink-params-panel-stub")).toBe(false);
        expect(inPlan("mavlink-mission-panel-stub")).toBe(true);
        wrapper.unmount();
    });

    it("says why the MSP transfer is off on a build with MAVLink telemetry only", async () => {
        connectionState.connectionValid = true;
        buildOptionsState.hasFlightPlan = false;
        const { wrapper } = await mountTab();
        expect(wrapper.find('[data-testid="flight-plan-no-msp"]').exists()).toBe(true);
        const transfer = wrapper.findAll(".content_toolbar button").filter((b) => /FC$/.test(b.text().trim()));
        expect(transfer).toHaveLength(2);
        expect(transfer.every((b) => b.attributes("disabled") !== undefined)).toBe(true);
        wrapper.unmount();
    });

    it("gives no such reason without an MSP connection", async () => {
        const { wrapper } = await mountTab();
        expect(wrapper.find('[data-testid="flight-plan-no-msp"]').exists()).toBe(false);
        wrapper.unmount();
    });
});
