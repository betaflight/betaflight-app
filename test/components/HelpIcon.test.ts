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

import { describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { mount } from "@vue/test-utils";

vi.mock("@nuxt/ui/composables", () => ({ useLocale: () => ({ dir: { value: "ltr" } }) }));

import HelpIcon from "../../src/components/elements/HelpIcon.vue";

/** The tooltip, showing its content when open. */
const Tooltip = defineComponent({
    props: ["open"],
    emits: ["update:open"],
    template: `<div><slot /><div v-if="open" class="tip"><slot name="content" /></div></div>`,
});

function helpIcon() {
    return mount(HelpIcon, {
        props: { text: "The help text" },
        global: { mocks: { $t: (key: string) => key }, stubs: { UTooltip: Tooltip, Tooltip, UIcon: true, Icon: true } },
    });
}

describe("HelpIcon", () => {
    it("can be reached with the keyboard and has a name", () => {
        const icon = helpIcon().find('[data-testid="help-icon"]');
        expect(icon.attributes("tabindex")).toBe("0");
        expect(icon.attributes("role")).toBe("button");
        expect(icon.attributes("aria-label")).toBe("helpIconLabel");
    });

    it("shows its text on a tap, and keeps the tap from what it sits in", async () => {
        const outer = vi.fn();
        const wrapper = mount(
            defineComponent({
                components: { HelpIcon },
                setup: () => ({ outer }),
                template: `<button @click="outer"><HelpIcon text="The help text" /></button>`,
            }),
            {
                global: {
                    mocks: { $t: (key: string) => key },
                    stubs: { UTooltip: Tooltip, Tooltip, UIcon: true, Icon: true },
                },
            },
        );
        expect(wrapper.find(".tip").exists()).toBe(false);
        await wrapper.find('[data-testid="help-icon"]').trigger("click");
        expect(wrapper.find(".tip").text()).toBe("The help text");
        expect(outer).not.toHaveBeenCalled();
    });

    it("opens and closes with Enter and Space", async () => {
        const wrapper = helpIcon();
        const icon = wrapper.find('[data-testid="help-icon"]');
        await icon.trigger("keydown", { key: "Enter" });
        expect(wrapper.find(".tip").exists()).toBe(true);
        await icon.trigger("keydown", { key: " " });
        expect(wrapper.find(".tip").exists()).toBe(false);
    });
});
