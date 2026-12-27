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
vi.mock("@/composables/useFlightPlan", () => ({
    useFlightPlan: () => ({
        showEditorDialog,
        editingWaypointUid,
        editingWaypoint,
        addWaypoint,
        updateWaypoint,
        cancelEdit: vi.fn(),
        defaultPatternFor: (type: string | undefined) => (type === "hold" ? "circle" : "none"),
        hasWaypointPosition: (type: string) => !["yaw_rate", "alt_change", "delay", "rtl"].includes(type),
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

describe("waypoint editing when display units change", () => {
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
            pattern: "circle",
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
            pattern: "circle",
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
            pattern: "circle",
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

    it("keeps the time a fly-over stays at its point, which the form has no field for", async () => {
        const wrapper = editor();
        editingWaypointUid.value = "wp";
        editingWaypoint.value = {
            latitude: 1,
            longitude: 2,
            altitude: 400,
            speed: 10,
            type: "flyover",
            duration: 0.5,
            pattern: "none",
        };
        showEditorDialog.value = true;
        await nextTick();
        await wrapper.find("form").trigger("submit");
        expect(updateWaypoint).toHaveBeenCalledWith("wp", expect.objectContaining({ type: "flyover", duration: 0.5 }));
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
