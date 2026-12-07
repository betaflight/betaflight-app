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

import { defineComponent, h } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import YesNoDialog from "../../src/components/dialogs/YesNoDialog.vue";

// The modal renders its slots; buttons and the checkbox become plain elements.
const stubs = {
    UModal: defineComponent({
        setup:
            (_, { slots }) =>
            () =>
                h("div", [slots.body?.(), slots.footer?.()]),
    }),
    UButton: defineComponent({
        emits: ["click"],
        setup:
            (_, { slots, emit }) =>
            () =>
                h("button", { onClick: () => emit("click") }, slots.default?.()),
    }),
    UCheckbox: defineComponent({
        props: { modelValue: Boolean, label: String },
        emits: ["update:modelValue"],
        setup:
            (props, { emit }) =>
            () =>
                h("input", {
                    type: "checkbox",
                    "aria-label": props.label,
                    checked: props.modelValue,
                    onChange: (e: Event) => emit("update:modelValue", (e.target as HTMLInputElement).checked),
                }),
    }),
};

// Nuxt UI components resolve under their own names (Modal, Button, ...) as well as U-prefixed.
const allStubs = {
    ...stubs,
    ...Object.fromEntries(Object.entries(stubs).map(([name, stub]) => [name.slice(1), stub])),
};

function mountDialog(props: Record<string, unknown> = {}) {
    return mount(YesNoDialog, {
        props: { title: "Title", text: "Body", yesText: "Yes", noText: "No", ...props },
        global: { stubs: allStubs },
    });
}

function button(wrapper: ReturnType<typeof mountDialog>, label: string) {
    const found = wrapper.findAll("button").find((b) => b.text() === label);
    if (!found) {
        throw new Error(`no ${label} button`);
    }
    return found;
}

describe("YesNoDialog", () => {
    it("has no checkbox unless asked for one", () => {
        const wrapper = mountDialog();
        expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false);
    });

    it("passes the checkbox state with the answer", async () => {
        const wrapper = mountDialog({ checkboxText: "Don't ask again" });
        await wrapper.find('input[type="checkbox"]').setValue(true);
        await button(wrapper, "No").trigger("click");

        expect(wrapper.emitted("no")).toEqual([[true]]);
    });

    it("opens with the checkbox cleared, whatever it was last time", async () => {
        const wrapper = mountDialog({ checkboxText: "Don't ask again" });
        await wrapper.find('input[type="checkbox"]').setValue(true);

        (wrapper.vm as unknown as { show: () => void }).show();
        await wrapper.vm.$nextTick();
        await button(wrapper, "Yes").trigger("click");

        expect(wrapper.emitted("yes")).toEqual([[false]]);
    });
});
