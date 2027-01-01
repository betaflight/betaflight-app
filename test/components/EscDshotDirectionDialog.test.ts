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

import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { describe, expect, it, vi } from "vitest";
import EscDshotDirectionDialog from "../../src/components/dialogs/EscDshotDirectionDialog.vue";

vi.mock("../../src/composables/motors/escDshotDirection/EscDshotDirectionMotorDriver", () => ({
    default: class {
        stopAllMotorsNow() {}
        deactivate() {}
    },
}));

vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

function mountDialog(escProtocolIsDshot = true, numberOfMotors = 4) {
    const wrapper = mount(EscDshotDirectionDialog, {
        props: { motorConfig: { escProtocolIsDshot, numberOfMotors, motorStopValue: 1000, motorSpinValue: 1065 } },
        global: { plugins: [createPinia()] },
    });
    const dialog = wrapper.get("dialog").element;
    dialog.setAttribute("open", "");
    dialog.close = () => dialog.removeAttribute("open");
    return wrapper;
}

describe("EscDshotDirectionDialog", () => {
    it.each([
        { state: "safety notice", escProtocolIsDshot: true, numberOfMotors: 4 },
        { state: "unsupported protocol", escProtocolIsDshot: false, numberOfMotors: 4 },
        { state: "missing motors", escProtocolIsDshot: true, numberOfMotors: 0 },
    ])(
        "can close from the $state before any start controls are shown",
        async ({ escProtocolIsDshot, numberOfMotors }) => {
            const wrapper = mountDialog(escProtocolIsDshot, numberOfMotors);
            try {
                expect(wrapper.find(".escDshotDirectionDialog-StartButton").exists()).toBe(false);
                await wrapper.get("#escDshotDirectionDialog-closebtn").trigger("click");
                expect(wrapper.emitted("close")).toHaveLength(1);
                expect(wrapper.get("dialog").element.open).toBe(false);
            } finally {
                wrapper.unmount();
            }
        },
    );
});
