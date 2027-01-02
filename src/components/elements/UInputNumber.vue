<!--
This file is part of Betaflight.

Betaflight is free software. You can redistribute this software
and/or modify this software under the terms of the GNU General
Public License as published by the Free Software Foundation,
either version 3 of the License, or (at your option) any later
version.

Betaflight is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

See the GNU General Public License for more details.

You should have received a copy of the GNU General Public
License along with this software.

If not, see <http://www.gnu.org/licenses/>.
-->
<template>
    <InputNumber @beforeinput="onBeforeInput" />
</template>

<script setup lang="ts">
// Replaces the Nuxt UI component of the same name in all templates (see nuxt-ui.vite.ts).
import { useAttrs } from "vue";
import { useLocale } from "@nuxt/ui/composables";
import InputNumber, { type InputNumberProps } from "@nuxt/ui/components/InputNumber.vue";

defineOptions({ name: "InputNumber" });
// Types only: every prop falls through to the Nuxt UI component.
defineProps</* @vue-ignore */ InputNumberProps>();

const attrs = useAttrs();
const { code } = useLocale();

function takesDecimals() {
    return !Number.isInteger(Number(attrs.step ?? 1)) || (attrs.stepSnapping ?? attrs["step-snapping"]) === false;
}

/**
 * The comma and the dot both type the decimal separator of the language. Without this, the number parser
 * drops the other one: "3,6" in English becomes 36. A field without decimals keeps its group separators.
 */
function onBeforeInput(event: InputEvent) {
    if (event.isComposing || (event.data !== "," && event.data !== ".") || !takesDecimals()) {
        return;
    }
    const decimal = new Intl.NumberFormat(code.value).formatToParts(0.1).find(({ type }) => type === "decimal")?.value;
    if (!decimal || event.data === decimal) {
        return;
    }
    event.preventDefault();
    const input = event.target as HTMLInputElement;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    if (!(input.value.slice(0, start) + input.value.slice(end)).includes(decimal)) {
        input.setRangeText(decimal, start, end, "end");
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
}
</script>
