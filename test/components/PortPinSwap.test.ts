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
import { mount } from "@vue/test-utils";
import { reactive, type ComponentPublicInstance } from "vue";
import USwitch from "@nuxt/ui/components/Switch.vue";
import PortPinSwap from "../../src/components/elements/PortPinSwap.vue";

function mountSwitch(state: { visible?: boolean; value?: boolean; disabled?: boolean; reason?: string }) {
    const pinSwap = reactive({ visible: true, value: false, changed: false, disabled: false, reason: "", ...state });
    const wrapper = mount(PortPinSwap, {
        props: { pinSwap, modelValue: pinSwap.value },
        slots: { default: "<span>port select</span>" },
        global: { mocks: { $t: (key: string) => key }, stubs: { HelpIcon: true } },
    });
    return { wrapper };
}

describe("PortPinSwap", () => {
    it("keeps the port select when there is no switch to show", () => {
        const { wrapper } = mountSwitch({ visible: false });

        expect(wrapper.findComponent(USwitch).exists()).toBe(false);
        expect(wrapper.text()).toBe("port select");
    });

    it("is locked with the reason as visible text", () => {
        const { wrapper } = mountSwitch({ disabled: true, reason: "the MCU cannot swap" });

        expect(wrapper.findComponent<ComponentPublicInstance>(USwitch).props()).toMatchObject({ disabled: true });
        expect(wrapper.text()).toContain("the MCU cannot swap");
    });

    it("turns an existing swap off and says that the user changed it", async () => {
        const { wrapper } = mountSwitch({ value: true });

        await wrapper.find("button[role=switch]").trigger("click");

        expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
        expect(wrapper.emitted("change")).toHaveLength(1);
    });
});
