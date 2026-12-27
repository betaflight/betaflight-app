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

import { describe, expect, it } from "vitest";
import { defineComponent, nextTick, ref, type DefineComponent } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import UTabs from "@nuxt/ui/components/Tabs.vue";
import SubtabNav from "../../src/components/elements/SubtabNav.vue";

/** The tabs as a component that the wrapper can be asked for. */
const Tabs = UTabs as unknown as DefineComponent<{ items: unknown[]; modelValue: string }>;

const items = [
    { label: "Rates", value: "rates" },
    { label: "Filters", value: "filters" },
];

describe("SubtabNav", () => {
    it("forwards its items and selection to UTabs", () => {
        const wrapper = mount(SubtabNav, {
            props: { items, modelValue: "filters" },
        });
        const tabs = wrapper.findComponent(Tabs);

        expect(tabs.props().items).toEqual(items);
        expect(tabs.props().modelValue).toBe("filters");
    });

    it("re-emits the tab selection so the parent owns the state", async () => {
        const wrapper = mount(SubtabNav, {
            props: { items, modelValue: "rates" },
        });

        await wrapper.findComponent(Tabs).vm.$emit("update:modelValue", "filters");

        expect(wrapper.emitted("update:modelValue")).toEqual([["filters"]]);
    });

    it("links each tab to the view it shows, and a view built later once it exists", async () => {
        // The tabs are drawn without panels of their own; the page owns them and says which is which.
        const Page = defineComponent({
            components: { SubtabNav },
            setup: () => ({
                items,
                view: ref("rates"),
                opened: ref(false),
                panels: { rates: "p-rates", filters: "p-filters" },
            }),
            template: `<div>
                <SubtabNav v-model="view" :items="items" :panels="panels" />
                <div id="p-rates" role="tabpanel"></div>
                <div v-if="opened" id="p-filters" role="tabpanel"></div>
            </div>`,
        });
        const wrapper = mount(Page, { attachTo: document.body });
        await flushPromises();
        const tabs = () => wrapper.findAll('[role="tab"]');
        const panel = (id: string) => wrapper.find(`#${id}`);

        expect(tabs()[0]!.attributes("aria-controls")).toBe("p-rates");
        expect(panel("p-rates").attributes("aria-labelledby")).toBe(tabs()[0]!.attributes("id"));
        // No view to point at yet.
        expect(tabs()[1]!.attributes("aria-controls")).toBeUndefined();

        (wrapper.vm as unknown as { opened: boolean; view: string }).opened = true;
        (wrapper.vm as unknown as { opened: boolean; view: string }).view = "filters";
        await nextTick();
        await flushPromises();
        expect(tabs()[1]!.attributes("aria-controls")).toBe("p-filters");
        expect(panel("p-filters").attributes("aria-labelledby")).toBe(tabs()[1]!.attributes("id"));
        expect(tabs()[0]!.attributes("aria-controls")).toBe("p-rates");
        wrapper.unmount();
    });

    it("leaves its tabs as they are when the page names no views", async () => {
        const wrapper = mount(SubtabNav, { props: { items, modelValue: "rates" }, attachTo: document.body });
        await flushPromises();
        expect(wrapper.findAll('[role="tab"]').every((tab) => tab.attributes("aria-controls") === undefined)).toBe(
            true,
        );
        wrapper.unmount();
    });

    it("does not change the selection on its own", async () => {
        const wrapper = mount(SubtabNav, {
            props: { items, modelValue: "rates" },
        });

        await wrapper.findComponent(Tabs).vm.$emit("update:modelValue", "filters");

        expect(wrapper.findComponent(Tabs).props().modelValue).toBe("rates");
    });
});
