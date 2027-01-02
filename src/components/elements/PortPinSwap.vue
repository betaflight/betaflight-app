<template>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <slot />
        <div v-if="pinSwap.visible" class="flex flex-col gap-1">
            <SettingRow :label="$t('portsPinSwap')" :help="$t('portsPinSwapHelp')">
                <USwitch
                    v-model="swapped"
                    :disabled="pinSwap.disabled"
                    :aria-label="$t('portsPinSwap')"
                    @update:model-value="emit('change')"
                />
            </SettingRow>
            <span v-if="pinSwap.reason" class="text-xs text-muted">{{ pinSwap.reason }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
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

import type { useFeaturePort } from "@/composables/ports/useFeaturePort";
import SettingRow from "./SettingRow.vue";

defineProps<{ pinSwap: ReturnType<typeof useFeaturePort>["pinSwap"] }>();
const swapped = defineModel<boolean>({ required: true });
const emit = defineEmits<{ change: [] }>();
</script>
