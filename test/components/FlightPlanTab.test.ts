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
import { beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { defineComponent, nextTick, reactive, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import MSPCodes from "@/js/msp/MSPCodes";

const connectionState = reactive({ connectionValid: true });
const buildOptionsState = reactive({ hasFlightPlan: true });
const sendCliCommandMock = vi.fn();
const mspPromiseMock = vi.fn();
const scheduleReconnectMock = vi.fn();

vi.mock("@/js/gui_log", () => ({ gui_log: vi.fn() }));
/** A text as its key, with the numbers it names: a waypoint's, or the places of a move. */
function translate(key: string, params?: { number?: number; from?: number; to?: number }): string {
    if (params?.from) {
        return `${key}:${params.from}>${params.to}`;
    }
    return params?.number ? `${key}:${params.number}` : key;
}
vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: translate }) }));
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
const autoReadOptions: { mspBusy?: { value: boolean } } = {};
vi.mock("@/composables/useMavlinkMissionAutoRead", () => ({
    useMavlinkMissionAutoRead: (options: { mspBusy: { value: boolean } }) => {
        autoReadOptions.mspBusy = options.mspBusy;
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

/** The list, as far as the tab uses it: it is told of a clear in the app alone. */
const planCleared = vi.fn(async () => {});
const WaypointListStub = defineComponent({
    setup(_props, { expose }) {
        expose({ planCleared });
        return () => null;
    },
});

const TooltipStub = defineComponent({ template: "<span><slot /></span>" });
/** The waypoint list's own parts stand in for the Nuxt UI ones. */
const listGlobal = {
    mocks: { $t: translate },
    stubs: {
        UiBox: defineComponent({ template: "<div><slot /></div>" }),
        Dialog: DialogStub,
        UButton: ButtonStub,
        // Under both names: the component registers as Tooltip.
        UTooltip: TooltipStub,
        Tooltip: TooltipStub,
    },
};

function mountIn(tab: Component) {
    return mount(tab, {
        global: {
            mocks: { $t: (key: string) => key },
            stubs: {
                BaseTab: defineComponent({ template: "<div><slot /></div>" }),
                WikiButton: true,
                FlightPlanMap: true,
                WaypointList: WaypointListStub,
                WaypointEditor: true,
                ElevationProfile: true,
                SubtabNav: SubtabNavStub,
                UiBox: defineComponent({ template: "<div><slot /></div>" }),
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
}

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

    const wrapper = mountIn(FlightPlanTab);
    await flushPromises();
    /** The tab opened again, as after a visit to another tab: the plan and the stores are the same. */
    const mountAgain = async () => {
        const again = mountIn(FlightPlanTab);
        await flushPromises();
        return again;
    };
    return { wrapper, plan, dialogStore, mountAgain };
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

describe("FlightPlanTab toolbar and waypoint list", () => {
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
        // Said in the tab, where the clear was asked for: the log is not always on screen.
        const outcome = wrapper.find('[data-testid="flight-plan-fc-outcome"]');
        // In the words of what was asked for: a clear, not a save.
        expect(outcome.text()).toBe("flightPlanFCClearReverted");
        expect(outcome.classes()).toContain("text-error");
        wrapper.unmount();
    });

    it("says in the tab how a save to the flight controller ended, until the tab is opened again", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["# ok"], null);
        });
        const { wrapper, plan } = await mountTab();
        const outcome = () => wrapper.find('[data-testid="flight-plan-fc-outcome"]');
        expect(outcome().exists()).toBe(false);

        await wrapper.find('[data-testid="flight-plan-save"]').trigger("click");
        await flushPromises();
        expect(outcome().text()).toBe("flightPlanSavedToFC");
        expect(outcome().classes()).not.toContain("text-error");
        wrapper.unmount();

        // The plan's state outlives the tab; what an earlier visit ended with is not news on the next.
        expect(plan.fcOutcome.value).not.toBeNull();
        plan.clearFCOutcome();
        expect(plan.fcOutcome.value).toBeNull();
    });

    it("holds Save, Load and Clear back while the plan is written over MAVLink, and says why", async () => {
        const { ref } = await import("vue");
        const uploading = ref(false);
        // The store counts its own transfers; the tab reads only whether one writes.
        vi.doMock("@/stores/mavlinkMission", async () => {
            const actual = await vi.importActual<typeof import("@/stores/mavlinkMission")>("@/stores/mavlinkMission");
            return {
                ...actual,
                useMavlinkMissionStore: () =>
                    new Proxy(actual.useMavlinkMissionStore(), {
                        get: (store, key, receiver) =>
                            key === "uploading" ? uploading.value : Reflect.get(store, key, receiver),
                    }),
            };
        });
        onTestFinished(() => vi.doUnmock("@/stores/mavlinkMission"));
        const { wrapper } = await mountTab();
        const toolbar = (testId: string) => wrapper.find(`[data-testid="${testId}"]`).element as HTMLButtonElement;
        const buttons = ["flight-plan-clear", "flight-plan-load", "flight-plan-save"];
        const note = () => wrapper.find('[data-testid="flight-plan-mavlink-busy"]');
        expect(buttons.map((id) => toolbar(id).disabled)).toEqual([false, false, false]);
        expect(note().exists()).toBe(false);

        // An upload stores the whole mission at its last item: a save in between would mix the two.
        uploading.value = true;
        await flushPromises();
        expect(buttons.map((id) => toolbar(id).disabled)).toEqual([true, true, true]);
        expect(note().text()).toBe("flightPlanMavlinkBusy");
        // One line of text in the toolbar, which the page keeps room for.
        expect(wrapper.find('[data-testid="flight-plan-fc-outcome"]').exists()).toBe(false);
        sendCliCommandMock.mockClear();
        await wrapper.find('[data-testid="flight-plan-save"]').trigger("click");
        expect(sendCliCommandMock).not.toHaveBeenCalled();

        uploading.value = false;
        await flushPromises();
        expect(buttons.map((id) => toolbar(id).disabled)).toEqual([false, false, false]);
        expect(note().exists()).toBe(false);
        wrapper.unmount();
    });

    // Leaving the tab only cancels MSP requests: the CLI commands of a save stay queued and go on.
    it("finds a save that still runs when the tab is opened again, and starts nothing beside it", async () => {
        const answers: (() => void)[] = [];
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            answers.push(() => cb?.(["# ok"], null));
        });
        // With a plan in the editor the tab asks which plan to use; Keep current leaves the editor's.
        const { wrapper, mountAgain } = await mountTab();
        await wrapper.find('[data-testid="flight-plan-load-keep"]').trigger("click");
        await wrapper.find('[data-testid="flight-plan-save"]').trigger("click");
        await flushPromises();
        expect(answers).toHaveLength(1);
        wrapper.unmount();

        const again = await mountAgain();
        const button = (testId: string) => again.find(`[data-testid="${testId}"]`).element as HTMLButtonElement;
        expect(["flight-plan-clear", "flight-plan-load", "flight-plan-save"].map((id) => button(id).disabled)).toEqual([
            true,
            true,
            true,
        ]);
        // The Mission box and the automatic read hold back as well.
        expect(again.findComponent({ name: "MavlinkMissionPanel" }).props("mspBusy")).toBe(true);
        expect(autoReadOptions.mspBusy?.value).toBe(true);
        // Nothing is asked and nothing is loaded in between the save's commands.
        expect(again.find(".dialog").exists()).toBe(false);
        await again.find('[data-testid="flight-plan-save"]').trigger("click");
        await flushPromises();
        expect(sendCliCommandMock).toHaveBeenCalledTimes(1);

        while (answers.length > 0) {
            answers.shift()?.();
            await flushPromises();
        }
        expect(sendCliCommandMock.mock.calls.map(([command]) => command)).toEqual([
            "waypoint clear",
            expect.stringMatching(/^waypoint insert 0 /),
        ]);
        expect(button("flight-plan-save").disabled).toBe(false);
        expect(again.find('[data-testid="flight-plan-fc-outcome"]').text()).toBe("flightPlanSavedToFC");
        again.unmount();
    });

    it("waits with its load on opening for a mission upload over MAVLink to end", async () => {
        const { ref } = await import("vue");
        const uploading = ref(true);
        vi.doMock("@/stores/mavlinkMission", async () => {
            const actual = await vi.importActual<typeof import("@/stores/mavlinkMission")>("@/stores/mavlinkMission");
            return {
                ...actual,
                useMavlinkMissionStore: () =>
                    new Proxy(actual.useMavlinkMissionStore(), {
                        get: (store, key, receiver) =>
                            key === "uploading" ? uploading.value : Reflect.get(store, key, receiver),
                    }),
            };
        });
        onTestFinished(() => vi.doUnmock("@/stores/mavlinkMission"));
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.([], null);
        });
        const { wrapper, plan, mountAgain } = await mountTab();
        wrapper.unmount();
        // An empty editor loads the stored plan on opening, without a question.
        plan.clearPlan();
        sendCliCommandMock.mockClear();

        const again = await mountAgain();
        expect(sendCliCommandMock).not.toHaveBeenCalled();

        uploading.value = false;
        await flushPromises();
        expect(sendCliCommandMock.mock.calls.map(([command]) => command)).toEqual(["waypoint list"]);
        again.unmount();
    });

    // An empty plan saved would erase the stored one without a question; Clear plan asks.
    it("offers no save of an empty plan", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.([], null);
        });
        const { wrapper, plan } = await mountTab();
        const save = () => wrapper.find('[data-testid="flight-plan-save"]');
        expect((save().element as HTMLButtonElement).disabled).toBe(false);

        plan.clearPlan();
        await flushPromises();
        expect((save().element as HTMLButtonElement).disabled).toBe(true);
        sendCliCommandMock.mockClear();
        await save().trigger("click");
        expect(sendCliCommandMock).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("says in the Plan view that the plan stored in the app could not be read", async () => {
        localStorage.setItem("flightPlans", JSON.stringify({ flightPlans: { currentPlan: { waypoints: "none" } } }));
        connectionState.connectionValid = false;
        const { wrapper, plan, mountAgain } = await mountTab();
        // mountTab added a waypoint, which was stored; the stored plan is spoilt again for this visit.
        wrapper.unmount();
        localStorage.setItem("flightPlans", JSON.stringify({ flightPlans: { currentPlan: { waypoints: "none" } } }));

        const again = await mountAgain();
        const box = again.find('[data-testid="flight-plan-storage-error"]');
        expect(box.text()).toBe("flightPlanLoadError");
        expect(box.attributes("role")).toBe("alert");

        plan.addWaypoint({ latitude: 52.1, longitude: 5.1, altitude: 100, speed: 10, type: "flyover" });
        await flushPromises();
        expect(again.find('[data-testid="flight-plan-storage-error"]').exists()).toBe(false);
        again.unmount();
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
        const mspBusy = autoReadOptions.mspBusy;
        expect(mspBusy?.value).toBe(false);
        const markedWhenOver: boolean[] = [];
        watch(
            () => mspBusy?.value,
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
        // The Clear button is off for the empty plan: the list takes the keyboard and says what was done.
        expect(planCleared).toHaveBeenCalledOnce();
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

        const wrapper = mount(WaypointList, { global: listGlobal });
        await flushPromises();

        expect(wrapper.find(".hold-details").text()).toContain("flightPlanPatternNone");
        wrapper.unmount();
    });

    /** The waypoint list with three waypoints at latitudes 1, 2 and 3. In the page when focus is looked at. */
    async function mountList(attachTo?: HTMLElement) {
        vi.resetModules();
        setActivePinia(createPinia());
        const { useFlightPlan } = await import("@/composables/useFlightPlan");
        const { default: WaypointList } = await import("@/components/tabs/FlightPlan/WaypointList.vue");
        const plan = useFlightPlan();
        for (const latitude of [1, 2, 3]) {
            plan.addWaypoint({ latitude, longitude: 5, altitude: 100, speed: 10, type: "flyover" });
        }
        const wrapper = mount(WaypointList, { global: listGlobal, attachTo });
        await flushPromises();
        return { wrapper, plan };
    }

    it("keeps the keyboard on the waypoint that was moved, and says where it went", async () => {
        const { wrapper } = await mountList(document.body);
        const rows = () => wrapper.findAll('[data-testid="waypoint-item"]');
        const control = (row: number, name: string) => rows()[row]!.find(`[data-testid="waypoint-${name}"]`).element;
        const said = () => wrapper.find('[data-testid="waypoint-announcement"]');
        expect(said().attributes("aria-live")).toBe("polite");
        expect(said().text()).toBe("");

        // Down from the first row: the same waypoint's Down button, now in the second row.
        await rows()[0]!.find('[data-testid="waypoint-down"]').trigger("click");
        await flushPromises();
        expect(document.activeElement).toBe(control(1, "down"));
        expect(said().text()).toBe("flightPlanWaypointMoved:1>2");

        // Down again reaches the end, where Down is off: the focus goes to Up, not to nothing.
        await rows()[1]!.find('[data-testid="waypoint-down"]').trigger("click");
        await flushPromises();
        expect((control(2, "down") as HTMLButtonElement).disabled).toBe(true);
        expect(document.activeElement).toBe(control(2, "up"));
        expect(said().text()).toBe("flightPlanWaypointMoved:2>3");
        wrapper.unmount();
    });

    it("puts the keyboard on the row that took a deleted waypoint's place, and on Add when none is left", async () => {
        vi.useFakeTimers();
        try {
            const { wrapper, plan } = await mountList(document.body);
            const rows = () => wrapper.findAll('[data-testid="waypoint-item"]');
            const remove = async (row: number) => {
                await rows()[row]!.find('[data-testid="waypoint-delete"]').trigger("click");
                await wrapper
                    .findAll(".dialog button")
                    .find((b) => b.text().trim() === "delete")!
                    .trigger("click");
                await vi.runAllTimersAsync();
            };

            await rows()[1]!.find('[data-testid="waypoint-delete"]').trigger("click");
            // Plain text, with the waypoint's number.
            expect(wrapper.find(".dialog p").text()).toBe("flightPlanDeleteWaypointConfirm:2");
            await wrapper
                .findAll(".dialog button")
                .find((b) => b.text().trim() === "delete")!
                .trigger("click");
            await vi.runAllTimersAsync();
            expect(plan.sortedWaypoints.value.map((wp) => wp.latitude)).toEqual([1, 3]);
            expect(document.activeElement).toBe(rows()[1]!.find('[data-testid="waypoint-select"]').element);
            expect(wrapper.find('[data-testid="waypoint-announcement"]').text()).toBe("flightPlanWaypointDeleted:2");

            // The last row has none after it: the row before.
            await remove(1);
            expect(document.activeElement).toBe(rows()[0]!.find('[data-testid="waypoint-select"]').element);
            await remove(0);
            expect(rows()).toHaveLength(0);
            expect(document.activeElement).toBe(wrapper.find('[data-testid="waypoint-add"]').element);
            wrapper.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it("announces a delete each time, also when its text is the same as the last one", async () => {
        vi.useFakeTimers();
        try {
            const { wrapper } = await mountList(document.body);
            const output = wrapper.find('[data-testid="waypoint-announcement"]');
            const texts: string[] = [];
            const seen = new MutationObserver(() => texts.push(output.text()));
            seen.observe(output.element, { childList: true, characterData: true, subtree: true });
            for (let i = 0; i < 2; i++) {
                await wrapper.findAll('[data-testid="waypoint-delete"]')[1]!.trigger("click");
                await wrapper
                    .findAll(".dialog button")
                    .find((b) => b.text().trim() === "delete")!
                    .trigger("click");
                await vi.runAllTimersAsync();
            }
            // Twice "Waypoint 2 deleted.": the text changed in between, or the second is not read out.
            expect(texts.filter((text) => text === "flightPlanWaypointDeleted:2")).toHaveLength(2);
            seen.disconnect();
            wrapper.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it("says that the plan was cleared and takes the keyboard to Add, and forgets what it said of a plan that is gone", async () => {
        vi.useFakeTimers();
        try {
            const { wrapper, plan } = await mountList(document.body);
            const announcement = () => wrapper.find('[data-testid="waypoint-announcement"]').text();
            await wrapper.findAll('[data-testid="waypoint-down"]')[0]!.trigger("click");
            await vi.runAllTimersAsync();
            expect(announcement()).toBe("flightPlanWaypointMoved:1>2");

            // Cleared from outside the list, as after a clear on the flight controller: nothing stale stays.
            plan.clearPlan();
            await vi.runAllTimersAsync();
            expect(announcement()).toBe("");

            // Cleared in the app alone: the tab tells the list.
            await (wrapper.vm as unknown as { planCleared: () => Promise<void> }).planCleared();
            expect(announcement()).toBe("flightPlanCleared");
            expect(document.activeElement).toBe(wrapper.find('[data-testid="waypoint-add"]').element);
            wrapper.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it("draws a selected row's buttons solid neutral, where soft ones would not stand out", async () => {
        const { wrapper, plan } = await mountList();
        const look = (row: number) => {
            const button = wrapper
                .findAll('[data-testid="waypoint-item"]')
                [row]!.findComponent('[data-testid="waypoint-delete"]') as VueWrapper;
            const props = button.props() as { variant?: string; color?: string };
            return [props.variant, props.color];
        };
        expect(look(0)).toEqual(["soft", "error"]);
        plan.selectWaypoint(plan.sortedWaypoints.value[0]!.uid);
        await flushPromises();
        expect(look(0)).toEqual(["solid", "neutral"]);
        expect(look(1)).toEqual(["soft", "error"]);
        wrapper.unmount();
    });

    it("selects and reorders waypoints with buttons, for the keyboard and a screen reader", async () => {
        const { wrapper, plan } = await mountList();
        const order = () => plan.sortedWaypoints.value.map((wp) => wp.latitude);
        const rows = () => wrapper.findAll('[data-testid="waypoint-item"]');
        expect(wrapper.find("ol").exists()).toBe(true);
        expect(rows().every((row) => row.element.tagName === "LI")).toBe(true);

        const select = rows()[1]!.find('[data-testid="waypoint-select"]');
        expect(select.element.tagName).toBe("BUTTON");
        expect(select.attributes("aria-current")).toBeUndefined();
        await select.trigger("click");
        expect(plan.selectedWaypointUid.value).toBe(plan.sortedWaypoints.value[1]!.uid);
        expect(rows()[1]!.find('[data-testid="waypoint-select"]').attributes("aria-current")).toBe("true");

        await rows()[0]!.find('[data-testid="waypoint-down"]').trigger("click");
        expect(order()).toEqual([2, 1, 3]);
        await rows()[2]!.find('[data-testid="waypoint-up"]').trigger("click");
        expect(order()).toEqual([2, 3, 1]);
        // Neither end can move further.
        expect(rows()[0]!.find('[data-testid="waypoint-up"]').attributes("disabled")).toBeDefined();
        expect(rows()[2]!.find('[data-testid="waypoint-down"]').attributes("disabled")).toBeDefined();
        expect(rows()[1]!.find('[data-testid="waypoint-up"]').attributes("disabled")).toBeUndefined();
        wrapper.unmount();
    });

    it("names each row's buttons with the waypoint's number", async () => {
        const { wrapper } = await mountList();
        const second = wrapper.findAll('[data-testid="waypoint-item"]')[1]!;
        const names = ["up", "down", "edit", "delete"].map((name) =>
            second.find(`[data-testid="waypoint-${name}"]`).attributes("aria-label"),
        );
        expect(names).toEqual([
            "flightPlanMoveWaypointUp:2",
            "flightPlanMoveWaypointDown:2",
            "flightPlanEditWaypointNumber:2",
            "flightPlanDeleteWaypointNumber:2",
        ]);
        wrapper.unmount();
    });

    it("lists a speed of 0 as the default speed, not as a speed of nothing", async () => {
        const { wrapper, plan } = await mountList();
        const first = plan.sortedWaypoints.value[0]!;
        plan.updateWaypoint(first.uid, { ...first, speed: 0 });
        await flushPromises();
        const details = wrapper.findAll(".waypoint-details")[0]!.text();
        expect(details).toContain("flightPlanSpeedDefault");
        expect(details).not.toMatch(/\b0 (mph|km\/h|kn)/);
        wrapper.unmount();
    });

    it("shows the time a waypoint stays at its point", async () => {
        const { wrapper, plan } = await mountList();
        expect(wrapper.find('[data-testid="waypoint-dwell"]').exists()).toBe(false);
        plan.updateWaypoint(plan.sortedWaypoints.value[0]!.uid, { duration: 0.5 });
        await flushPromises();
        expect(wrapper.find('[data-testid="waypoint-dwell"]').text()).toContain("flightPlanDwell");
        wrapper.unmount();
    });

    it("asks before Load from FC replaces waypoints, and loads only on the answer", async () => {
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            cb?.(["waypoint insert 0 52.1000000 5.1000000 3048 0 FLYOVER 0 NONE"], null);
        });
        const { wrapper, plan } = await mountTab();
        const button = (scope: string, label: string) =>
            wrapper.findAll(`${scope} button`).find((b) => b.text().trim() === label)!;
        // The tab asked on opening, since the plan has a waypoint: keep it.
        await button(".dialog", "flightPlanKeepLocal").trigger("click");
        expect(wrapper.find(".dialog").exists()).toBe(false);
        plan.addWaypoint({ latitude: 1, longitude: 2 });
        expect(plan.waypoints.value).toHaveLength(2);

        await button(".content_toolbar", "flightPlanLoadFromFC").trigger("click");
        await flushPromises();
        // Asked as Read mission (MAVLink) asks: the same title and buttons, with the plan's size.
        const asked = wrapper.find('.dialog[data-title="mavlinkPlanReplaceTitle"]');
        expect(asked.exists()).toBe(true);
        expect(asked.text()).toContain("flightPlanLoadReplaceBody");
        expect(sendCliCommandMock).not.toHaveBeenCalled();
        expect(plan.waypoints.value).toHaveLength(2);

        await button(".dialog", "mavlinkPlanKeep").trigger("click");
        expect(sendCliCommandMock).not.toHaveBeenCalled();
        expect(plan.waypoints.value).toHaveLength(2);

        await button(".content_toolbar", "flightPlanLoadFromFC").trigger("click");
        await button(".dialog", "mavlinkPlanReplace").trigger("click");
        await flushPromises();
        expect(sendCliCommandMock).toHaveBeenCalledWith("waypoint list", expect.any(Function), expect.anything());
        expect(plan.waypoints.value).toHaveLength(1);
        wrapper.unmount();
    });

    it("shows progress on Load from FC while it runs, with Save and Clear off, and names the Plan view", async () => {
        let answer: ((lines: string[], err?: Error | null) => void) | undefined;
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            answer = cb;
        });
        const { wrapper } = await mountTab();
        const byId = (id: string) => wrapper.find(`[data-testid="${id}"]`);
        const spins = (id: string) => byId(id).find(".animate-spin").exists();
        const panel = byId("flight-plan-view-plan");
        expect(panel.attributes("role")).toBe("tabpanel");
        expect(panel.attributes("aria-label")).toBe("flightPlanViewPlan");

        // The tab asked on opening: load.
        await wrapper
            .findAll(".dialog button")
            .find((b) => b.text().trim() === "flightPlanLoadFromFC")!
            .trigger("click");
        await flushPromises();
        expect(spins("flight-plan-load")).toBe(true);
        expect(byId("flight-plan-save").attributes("disabled")).toBeDefined();
        expect(spins("flight-plan-save")).toBe(false);
        expect(byId("flight-plan-clear").attributes("disabled")).toBeDefined();

        answer?.(["waypoint insert 0 52.1000000 5.1000000 3048 0 FLYOVER 0 NONE"], null);
        await flushPromises();
        expect(spins("flight-plan-load")).toBe(false);
        expect(byId("flight-plan-save").attributes("disabled")).toBeUndefined();
        wrapper.unmount();
    });

    it("offers no clear of an empty plan that is only in the app", async () => {
        connectionState.connectionValid = false;
        const { wrapper, plan } = await mountTab();
        const clear = () => wrapper.find('[data-testid="flight-plan-clear"]');
        expect(clear().attributes("disabled")).toBeUndefined();
        plan.clearPlan();
        await flushPromises();
        expect(clear().attributes("disabled")).toBeDefined();
        // Why Load and Save are off.
        expect(wrapper.find('[data-testid="flight-plan-not-connected"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("offers a clear of an empty plan with a flight controller connected, which may still store one", async () => {
        const { wrapper, plan } = await mountTab();
        await wrapper
            .findAll(".dialog button")
            .find((b) => b.text().trim() === "flightPlanKeepLocal")!
            .trigger("click");
        plan.clearPlan();
        await flushPromises();
        expect(wrapper.find('[data-testid="flight-plan-clear"]').attributes("disabled")).toBeUndefined();
        expect(wrapper.find('[data-testid="flight-plan-not-connected"]').exists()).toBe(false);
        wrapper.unmount();
    });

    it("shows the progress of a clear on the Clear button, not on Save", async () => {
        let answer: ((lines: string[], err?: Error | null) => void) | undefined;
        sendCliCommandMock.mockImplementation((_cmd: string, cb?: (lines: string[], err?: Error | null) => void) => {
            answer = cb;
        });
        const { wrapper } = await mountTab();
        const spins = (id: string) => wrapper.find(`[data-testid="${id}"]`).find(".animate-spin").exists();
        await wrapper
            .findAll(".dialog button")
            .find((b) => b.text().trim() === "flightPlanKeepLocal")!
            .trigger("click");
        await triggerClearConfirm(wrapper);
        expect(spins("flight-plan-clear")).toBe(true);
        expect(spins("flight-plan-save")).toBe(false);
        answer?.(["###ERROR IN waypoint: FAILED"], null);
        await flushPromises();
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
        // The toolbar is part of the Plan view, and hidden with it.
        expect(planView(wrapper).find(".content_toolbar").exists()).toBe(true);
        await show(wrapper, "fly");
        expect(planView(wrapper).attributes("style")).toContain("display: none");
        expect(flyView(wrapper).find(".content_toolbar").exists()).toBe(false);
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
