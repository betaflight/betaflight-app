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
import type { DefineComponent } from "vue";
import USelect from "@nuxt/ui/components/Select.vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, nextTick, ref } from "vue";
import InputNumber from "@nuxt/ui/components/InputNumber.vue";
import WaypointEditor from "@/components/tabs/FlightPlan/WaypointEditor.vue";
import { useDisplayUnits } from "@/composables/useDisplayUnits";

const showEditorDialog = ref(false);
const editingWaypointUid = ref<string | null>(null);
const editingWaypoint = ref<unknown>(null);
const addWaypoint = vi.fn<(waypoint: { speed: number }) => boolean>(() => true);
const updateWaypoint = vi.fn(() => true);
const validationError = ref<string | null>(null);
const cancelEdit = vi.fn();
vi.mock("@/composables/useFlightPlan", () => ({
    useFlightPlan: () => ({
        showEditorDialog,
        editingWaypointUid,
        editingWaypoint,
        addWaypoint,
        updateWaypoint,
        cancelEdit,
        defaultPatternFor: (type: string | undefined) => (type === "hold" ? "orbit" : "none"),
        hasWaypointPosition: (type: string) => !["yaw_rate", "alt_change", "delay", "rtl"].includes(type),
        validationError,
        clearValidationError: () => {
            validationError.value = null;
        },
    }),
}));
vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const Input = defineComponent({
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: `<input type="number" :value="modelValue" @input="$emit('update:modelValue', Number($event.target.value))">`,
});
const Dialog = defineComponent({ template: "<div><slot/><slot name='footer'/></div>" });
const Row = defineComponent({ template: "<div><slot/></div>" });
const Button = defineComponent({ template: "<button><slot/></button>" });

function editor() {
    return mount(WaypointEditor, {
        global: {
            mocks: { $t: (key: string) => key },
            stubs: { Dialog, SettingRow: Row, UInputNumber: Input, USelect: true, UButton: Button },
        },
    });
}

describe("WaypointEditor", () => {
    beforeEach(() => {
        useDisplayUnits().setUnitSystem("imperial");
        showEditorDialog.value = false;
        editingWaypointUid.value = null;
        editingWaypoint.value = null;
        addWaypoint.mockClear();
        updateWaypoint.mockClear();
    });

    it("preserves edited physical values across repeated switches and save", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        const inputs = wrapper.findAll("input");
        await inputs[0]!.setValue("52.1");
        await inputs[1]!.setValue("5.1");
        await inputs[2]!.setValue("401");
        await inputs[3]!.setValue("10.3");
        await inputs[2]!.trigger("blur");
        await inputs[3]!.trigger("blur");
        expect((inputs[2]!.element as HTMLInputElement).value).toBe("401");
        useDisplayUnits().setUnitSystem("metric");
        await nextTick();
        expect((inputs[2]!.element as HTMLInputElement).value).toBe("122");
        useDisplayUnits().setUnitSystem("imperial");
        await nextTick();
        expect((inputs[2]!.element as HTMLInputElement).value).toBe("401");
        useDisplayUnits().setUnitSystem("british");
        await nextTick();
        expect((inputs[2]!.element as HTMLInputElement).value).toBe("122");
        expect((inputs[3]!.element as HTMLInputElement).value).toBe("10.3");
        await wrapper.find("form").trigger("submit");
        expect(addWaypoint).toHaveBeenCalledWith(expect.objectContaining({ altitude: 401 }));
        expect(addWaypoint.mock.calls[0]![0].speed).toBeCloseTo(10.3 / 1.150779448, 6);
        wrapper.unmount();
    });

    it("does not round an untouched saved waypoint when units change", async () => {
        const wrapper = editor();
        editingWaypointUid.value = "wp";
        editingWaypoint.value = {
            latitude: 1,
            longitude: 2,
            altitude: 400.3,
            speed: 10.26,
            type: "flyover",
            duration: 1,
            pattern: "orbit",
        };
        showEditorDialog.value = true;
        await nextTick();
        useDisplayUnits().setUnitSystem("metric");
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ altitude: 400.3, speed: 10.26 }));
        wrapper.unmount();
    });

    it("shows a duration read from a vehicle rounded, and saves it as it was when untouched", async () => {
        const wrapper = editor();
        const tenSeconds = 100 / 600;
        editingWaypointUid.value = "wp";
        editingWaypoint.value = {
            latitude: 1,
            longitude: 2,
            altitude: 400,
            speed: 10,
            type: "hold",
            duration: tenSeconds,
            pattern: "orbit",
        };
        showEditorDialog.value = true;
        await nextTick();
        const shown = wrapper.findAll("input").map((input) => Number((input.element as HTMLInputElement).value));
        expect(shown).toContain(0.17);
        expect(shown).not.toContain(tenSeconds);

        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ duration: tenSeconds }));
        wrapper.unmount();
    });

    it("does not change a duration finer than the field's step when the field is only passed through", async () => {
        const tenSeconds = 100 / 600;
        const wrapper = mount(WaypointEditor, {
            attachTo: document.body,
            global: {
                mocks: { $t: (key: string) => key },
                // The real number input: it is the one that would snap a value to its step on blur.
                stubs: { Dialog, SettingRow: Row, UInputNumber: InputNumber, USelect: true, UButton: Button },
            },
        });
        editingWaypointUid.value = "wp";
        editingWaypoint.value = {
            latitude: 1,
            longitude: 2,
            altitude: 400,
            speed: 10,
            type: "hold",
            duration: tenSeconds,
            pattern: "orbit",
        };
        showEditorDialog.value = true;
        await nextTick();
        const duration = wrapper.find('input[aria-label="flightPlanDurationAria"]');
        expect((duration.element as HTMLInputElement).value).toBe("0.17");
        await duration.trigger("focus");
        await duration.trigger("blur");
        await nextTick();
        expect((duration.element as HTMLInputElement).value).toBe("0.17");

        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ duration: tenSeconds }));
        wrapper.unmount();
    });

    /** The editor with the real number input: it is the one that rounds or snaps a value on blur. */
    function realEditor() {
        return mount(WaypointEditor, {
            attachTo: document.body,
            global: {
                mocks: { $t: (key: string) => key },
                stubs: { Dialog, SettingRow: Row, UInputNumber: InputNumber, USelect: true, UButton: Button },
            },
        });
    }
    const stored = (fields: Record<string, unknown>) => ({
        latitude: 1,
        longitude: 2,
        altitude: 400,
        speed: 10,
        type: "flyover",
        duration: 0,
        pattern: "none",
        ...fields,
    });
    async function open(waypoint: Record<string, unknown>) {
        editingWaypointUid.value = "wp";
        editingWaypoint.value = waypoint;
        showEditorDialog.value = true;
        await nextTick();
    }
    async function passThrough(input: ReturnType<ReturnType<typeof realEditor>["find"]>) {
        await input.trigger("focus");
        await input.trigger("blur");
        await nextTick();
    }

    it.each(["flyover", "flyby", "land", "takeoff"])(
        "shows the time a %s waypoint stays at its point, and keeps it on an edit",
        async (type) => {
            const wrapper = editor();
            await open(stored({ type, duration: 0.5 }));
            const shown = wrapper.findAll("input").map((input) => Number((input.element as HTMLInputElement).value));
            expect(shown).toContain(0.5);
            await wrapper.find("form").trigger("submit");
            expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ type, duration: 0.5 }));
            wrapper.unmount();
        },
    );

    it("lets the time a waypoint stays be removed", async () => {
        const wrapper = editor();
        await open(stored({ type: "land", duration: 0.5 }));
        const inputs = wrapper.findAll("input");
        const last = inputs[inputs.length - 1]!;
        await last.setValue("0");
        // The real number input, when an earlier test mounted it, takes the value on blur.
        await last.trigger("blur");
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ type: "land", duration: 0 }));
        wrapper.unmount();
    });

    it("adds a waypoint that does not stay", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        // The number field takes a typed value when it is left.
        const inputs = wrapper.findAll("input");
        await inputs[0]!.setValue("52.1");
        await inputs[0]!.trigger("blur");
        await inputs[1]!.setValue("5.1");
        await inputs[1]!.trigger("blur");
        await wrapper.find("form").trigger("submit");
        expect(addWaypoint).toHaveBeenCalledWith(
            expect.objectContaining({ type: "flyover", duration: 0, latitude: 52.1, longitude: 5.1 }),
        );
        wrapper.unmount();
    });

    it("adds no waypoint without a position: 0°, 0° is not a default", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        const inputs = wrapper.findAll("input");
        expect((inputs[0]!.element as HTMLInputElement).value).toBe("");
        expect((inputs[1]!.element as HTMLInputElement).value).toBe("");
        await wrapper.find("form").trigger("submit");
        expect(addWaypoint).not.toHaveBeenCalled();
        wrapper.unmount();
    });

    it("saves once when the button is clicked twice, the second time while the dialog closes", async () => {
        // The mocked save closes nothing itself: the editor does, and stays mounted while it closes.
        const wrapper = editor();
        await open(stored({ latitude: 12.5, longitude: 7.25, altitude: 400 }));
        await wrapper.find("form").trigger("submit");
        expect(showEditorDialog.value).toBe(false);
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledTimes(1);
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ latitude: 12.5, longitude: 7.25 }));
        wrapper.unmount();
    });

    it("shows the stored values again when the same waypoint is opened right after a cancel", async () => {
        const wrapper = editor();
        await open(stored({ latitude: 12.5, longitude: 7.25 }));
        const latitude = () => wrapper.findAll("input")[0]!;
        await latitude().setValue("40");
        await latitude().trigger("blur");
        expect((latitude().element as HTMLInputElement).value).toBe("40");
        showEditorDialog.value = false;
        await nextTick();
        // Before the reset that follows a close.
        showEditorDialog.value = true;
        await nextTick();
        expect((latitude().element as HTMLInputElement).value).toBe("12.5");
        wrapper.unmount();
    });

    it("saves from the footer button as a submit of the form, so Enter in a field saves too", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        const save = wrapper.find('[data-testid="waypoint-editor-save"]');
        expect(save.attributes("type")).toBe("submit");
        expect(save.attributes("form")).toBe(wrapper.find("form").attributes("id"));
        expect(save.attributes("form")).toBeTruthy();
        wrapper.unmount();
    });

    // The firmware has one orbit; "Circle" was a second name for it that came back as "Orbit".
    it("offers each hold pattern of the firmware once", async () => {
        const wrapper = editor();
        await open(stored({ type: "hold", pattern: "orbit", duration: 1 }));
        const selects = wrapper.findAllComponents<DefineComponent>(USelect as unknown as DefineComponent);
        const patterns = (selects[selects.length - 1].props() as { items: { value: string }[] }).items;
        expect(patterns.map((item) => item.value)).toEqual(["none", "figure8", "orbit"]);
        wrapper.unmount();
    });

    it("gives a waypoint made a hold the pattern of a new hold", async () => {
        const wrapper = editor();
        await open(stored({ type: "flyover", pattern: "none", duration: 0 }));
        wrapper
            .findComponent<DefineComponent>(USelect as unknown as DefineComponent)
            .vm.$emit("update:modelValue", "hold");
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ type: "hold", pattern: "orbit" }));
        wrapper.unmount();
    });

    const setType = async (wrapper: ReturnType<typeof editor>, type: string) => {
        wrapper
            .findComponent<DefineComponent>(USelect as unknown as DefineComponent)
            .vm.$emit("update:modelValue", type);
        await nextTick();
    };
    const field = (wrapper: ReturnType<typeof editor>, name: string) =>
        wrapper.find(`input[aria-label="${name}"]`).element as HTMLInputElement;

    it.each(["rtl", "delay", "yaw_rate", "alt_change"])(
        "asks for a position when a %s waypoint, which has none, is made one that has",
        async (type) => {
            // Such a waypoint stores zeros where it has no value: they are not a place, height or speed.
            const wrapper = editor();
            await open(stored({ latitude: 0, longitude: 0, altitude: 0, speed: 0, type }));
            await setType(wrapper, "flyover");
            expect(field(wrapper, "flightPlanLatitudeAria").value).toBe("");
            expect(field(wrapper, "flightPlanLongitudeAria").value).toBe("");
            expect(field(wrapper, "flightPlanSpeedAria").value).toBe("11.5");
            if (type !== "alt_change") {
                expect(field(wrapper, "flightPlanAltitudeAria").value).toBe("400");
            }
            await wrapper.find("form").trigger("submit");
            expect(updateWaypoint).not.toHaveBeenCalled();
            wrapper.unmount();
        },
    );

    // A hold of 0.1 s shows 0 min. As a fly-over it starts from 0, which is what is saved: not the 0.1 s.
    it("does not bring back a stored duration that the change of type reset", async () => {
        const wrapper = editor();
        await open(stored({ type: "hold", duration: 1 / 600, pattern: "none" }));
        await setType(wrapper, "flyover");
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ type: "flyover", duration: 0 }));
        wrapper.unmount();
    });

    it("does not take a yaw rate for a speed, or a speed for a yaw rate, when the type changes", async () => {
        const wrapper = editor();
        await open(stored({ latitude: 0, longitude: 0, altitude: 0, speed: 90, type: "yaw_rate" }));
        expect(field(wrapper, "flightPlanYawRateAria").value).toBe("90");
        await setType(wrapper, "flyover");
        expect(field(wrapper, "flightPlanSpeedAria").value).toBe("11.5");
        // Back to what was stored.
        await setType(wrapper, "yaw_rate");
        expect(field(wrapper, "flightPlanYawRateAria").value).toBe("90");
        wrapper.unmount();

        // A flown waypoint made a yaw rate cap starts with no cap, not with its speed as a rate.
        const other = editor();
        await open(stored({ speed: 30 }));
        await setType(other, "yaw_rate");
        expect(field(other, "flightPlanYawRateAria").value).toBe("0");
        await setType(other, "hold");
        expect(field(other, "flightPlanSpeedAria").value).toBe("34.5");
        other.unmount();
    });

    it("keeps a typed speed when the type passes through one that has no speed", async () => {
        const wrapper = editor();
        await open(stored({ speed: 30 }));
        const speed = wrapper.find('input[aria-label="flightPlanSpeedAria"]');
        await speed.setValue("25");
        await speed.trigger("blur");
        await setType(wrapper, "rtl");
        await setType(wrapper, "flyover");
        expect(field(wrapper, "flightPlanSpeedAria").value).toBe("25");
        wrapper.unmount();
    });

    it("says by the speed field what a speed of 0 means", async () => {
        const wrapper = editor();
        await open(stored({}));
        const hint = wrapper.find('[data-testid="waypoint-speed-hint"]');
        expect(hint.text()).toBe("flightPlanSpeedDefaultHint");
        expect(wrapper.find('input[aria-label="flightPlanSpeedAria"]').attributes("aria-describedby")).toBe(
            hint.attributes("id"),
        );
        wrapper.unmount();
    });

    it("closes with the tab, so that it does not come back empty over the waypoint that was open", async () => {
        const wrapper = editor();
        await open(stored({ latitude: 12.5 }));
        wrapper.unmount();
        expect(showEditorDialog.value).toBe(false);
        expect(cancelEdit).toHaveBeenCalled();
    });

    it("takes the reason for a refusal away once the form is changed", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        validationError.value = "flightPlanAltitudeTooLow";
        await nextTick();
        await wrapper.findAll("input")[2]!.setValue("300");
        await nextTick();
        expect(wrapper.find('[data-testid="waypoint-editor-error"]').exists()).toBe(false);
        wrapper.unmount();
    });

    it("keeps a position's 7 decimals when its fields are only passed through", async () => {
        const wrapper = realEditor();
        await open(stored({ latitude: -33.8512345, longitude: 151.2098765 }));
        const latitude = wrapper.find('input[aria-label="flightPlanLatitudeAria"]');
        const longitude = wrapper.find('input[aria-label="flightPlanLongitudeAria"]');
        expect((latitude.element as HTMLInputElement).value).toBe("-33.8512345");
        await passThrough(latitude);
        await passThrough(longitude);
        expect((latitude.element as HTMLInputElement).value).toBe("-33.8512345");
        expect((longitude.element as HTMLInputElement).value).toBe("151.2098765");
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith(
            "wp",
            expect.objectContaining({ latitude: -33.8512345, longitude: 151.2098765 }),
        );
        wrapper.unmount();
    });

    it("saves an untouched position as it was stored, finer than the field shows", async () => {
        const wrapper = editor();
        await open(stored({ latitude: -33.85123456789, longitude: 151.20987654321 }));
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith(
            "wp",
            expect.objectContaining({ latitude: -33.85123456789, longitude: 151.20987654321 }),
        );
        wrapper.unmount();
    });

    it("does not cut a hold longer than an hour that another ground station stored", async () => {
        const longest = 65535 / 600;
        const wrapper = realEditor();
        await open(stored({ type: "hold", duration: longest, pattern: "none" }));
        const duration = wrapper.find('input[aria-label="flightPlanDurationAria"]');
        await passThrough(duration);
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ duration: longest }));
        wrapper.unmount();
    });

    it("says by the fields why a waypoint was refused", async () => {
        const wrapper = editor();
        showEditorDialog.value = true;
        await nextTick();
        expect(wrapper.find('[data-testid="waypoint-editor-error"]').exists()).toBe(false);
        validationError.value = "flightPlanAltitudeTooLow";
        await nextTick();
        const error = wrapper.find('[data-testid="waypoint-editor-error"]');
        expect(error.text()).toBe("flightPlanAltitudeTooLow");
        expect(error.attributes("role")).toBe("alert");
        validationError.value = null;
        wrapper.unmount();
    });

    it("keeps pattern as none when editing a non-hold waypoint loaded from FC", async () => {
        const wrapper = editor();
        editingWaypointUid.value = "wp-none";
        editingWaypoint.value = {
            latitude: 52.1,
            longitude: 5.1,
            altitude: 100,
            speed: 0,
            type: "flyover",
            duration: 0,
            pattern: "none",
        };
        showEditorDialog.value = true;
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith(
            "wp-none",
            expect.objectContaining({ type: "flyover", pattern: "none" }),
        );
        wrapper.unmount();
    });

    it("preserves none pattern when editing a hold waypoint loaded from FC", async () => {
        const wrapper = editor();
        editingWaypointUid.value = "wp-hold-none";
        editingWaypoint.value = {
            latitude: 52.1,
            longitude: 5.1,
            altitude: 100,
            speed: 0,
            type: "hold",
            duration: 1,
            pattern: "none",
        };
        showEditorDialog.value = true;
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith(
            "wp-hold-none",
            expect.objectContaining({ type: "hold", pattern: "none" }),
        );
        wrapper.unmount();
    });
});
