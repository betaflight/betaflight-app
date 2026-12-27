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
vi.mock("@/js/localization", () => ({
    i18n: {
        // As i18next: a value is escaped for HTML unless the caller says it is not going into markup.
        getMessage: (key: string, params?: { subject?: string; interpolation?: { escapeValue?: boolean } }) => {
            if (!params) {
                return key;
            }
            const subject = params.subject ?? "";
            return `${key}:${params.interpolation?.escapeValue === false ? subject : subject.replaceAll("&", "&amp;")}`;
        },
    },
}));

import HelpIcon from "../../src/components/elements/HelpIcon.vue";

/** The tooltip, showing its content when open. */
const Tooltip = defineComponent({
    props: ["open"],
    emits: ["update:open"],
    template: `<div><slot /><div v-if="open" class="tip"><slot name="content" /></div></div>`,
});

function helpIcon(subject?: string) {
    return mount(HelpIcon, {
        props: { text: "The help text", subject },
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

    it("is named after what its help is about, without the label's markup", () => {
        const icon = helpIcon('Altitude <span class="units">ft AMSL</span>').find('[data-testid="help-icon"]');
        expect(icon.attributes("aria-label")).toBe("helpIconLabelFor:Altitude ft AMSL");
    });

    it("is named in plain text: a character reference in the label is read as its character", () => {
        // An attribute holds text, not markup: "&amp;" there would be read out as written.
        const icon = helpIcon("GPS &amp; Compass").find('[data-testid="help-icon"]');
        expect(icon.attributes("aria-label")).toBe("helpIconLabelFor:GPS & Compass");
        expect(helpIcon("Yaw <b>P</b> &lt; 50").find('[data-testid="help-icon"]').attributes("aria-label")).toBe(
            "helpIconLabelFor:Yaw P < 50",
        );
    });

    it("shows where the keyboard focus is", () => {
        // A ring in place of the outline, so that it follows the round shape.
        const classes = helpIcon().find('[data-testid="help-icon"]').classes();
        expect(classes).toContain("focus-visible:ring-2");
        expect(classes).toContain("outline-hidden");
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

    it("opens with Enter and Space, and neither closes the help that focus opened", async () => {
        const wrapper = helpIcon();
        const icon = wrapper.find('[data-testid="help-icon"]');
        await icon.trigger("keydown", { key: "Enter" });
        expect(wrapper.find(".tip").exists()).toBe(true);
        await icon.trigger("keydown", { key: " " });
        expect(wrapper.find(".tip").exists()).toBe(true);
        await icon.trigger("keydown", { key: "Enter" });
        expect(wrapper.find(".tip").exists()).toBe(true);
    });
});
