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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import I18NextVue from "i18next-vue";
import i18next from "i18next";
import App from "@nuxt/ui/components/App.vue";
import SettingNumberRow from "@/components/elements/SettingNumberRow.vue";
import { i18n } from "@/js/localization";

/** Mounts a number field the way the tabs do: through a template that only names `UInputNumber`. */
async function field(language: string, props: Record<string, unknown>, initial = 3.5) {
    await i18next.changeLanguage(language);
    const value = ref<number | null | undefined>(initial);
    const wrapper = mount(
        defineComponent(
            () => () =>
                h(App, { locale: i18n.getUiLocale(language) }, () =>
                    h(SettingNumberRow, {
                        label: "field",
                        modelValue: value.value,
                        "onUpdate:modelValue": (next: number | null | undefined) => (value.value = next),
                        ...props,
                    }),
                ),
        ),
        { attachTo: document.body, global: { plugins: [[I18NextVue, { i18next }]] } },
    );
    await nextTick();
    const input = wrapper.get<HTMLInputElement>("input[role=spinbutton]").element;
    return { input, value };
}

/** Types over the whole value, one key at a time, as a browser does. */
async function type(input: HTMLInputElement, text: string) {
    input.focus();
    input.select();
    for (const data of text) {
        const init = { data, inputType: "insertText", bubbles: true, cancelable: true };
        if (input.dispatchEvent(new InputEvent("beforeinput", init))) {
            input.setRangeText(data, input.selectionStart!, input.selectionEnd!, "end");
            input.dispatchEvent(new InputEvent("input", init));
        }
        await nextTick();
    }
}

async function commit(input: HTMLInputElement) {
    input.blur();
    await nextTick();
}

enableAutoUnmount(afterEach);

const VOLTAGE = { step: 0.01, min: 1, max: 4.3 };

describe("UInputNumber decimal separator", () => {
    beforeEach(async () => {
        await i18next.init({ lng: "en", resources: {} });
    });

    it.each([
        ["en", "3,6", "3.6"],
        ["en", "3.6", "3.6"],
        ["fr", "3.6", "3,6"],
        ["fr", "3,6", "3,6"],
        ["de", "3.6", "3,6"],
    ])("reads the same value from both separators (%s, %s)", async (language, typed, shown) => {
        const { input, value } = await field(language, VOLTAGE);
        await type(input, typed);
        expect(input.value).toBe(shown);
        await commit(input);
        expect(value.value).toBe(3.6);
        expect(input.value).toBe(shown);
    });

    it("does not add a second decimal separator", async () => {
        const { input } = await field("en", VOLTAGE);
        await type(input, "3.6,1");
        expect(input.value).toBe("3.61");
    });

    it("keeps the group separator in a field without decimals", async () => {
        const { input, value } = await field("en", { min: 0, max: 20000 }, 0);
        await type(input, "1,500");
        await commit(input);
        expect(value.value).toBe(1500);
    });
});
