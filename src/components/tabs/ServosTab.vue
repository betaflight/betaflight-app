<template>
    <BaseTab tab-name="servos">
        <div class="content_wrapper">
            <div class="tab_title" v-html="$t('tabServos')"></div>
            <WikiButton docUrl="servos" />

            <div v-if="isSupported" class="flex flex-col gap-4">
                <UiBox :title="$t('servosChangeDirection')" type="neutral" collapsible>
                    <div class="overflow-x-auto">
                        <div
                            class="grid items-center gap-y-1 min-w-0"
                            :style="{
                                gridTemplateColumns: `max-content repeat(3, minmax(5rem, auto)) repeat(${totalChannels}, 2.5rem) minmax(7rem, auto)`,
                            }"
                        >
                            <!-- Header row -->
                            <div class="text-center text-xs font-bold py-1">{{ $t("servosName") }}</div>
                            <div class="text-center text-xs font-bold py-1">{{ $t("servosMin") }}</div>
                            <div class="text-center text-xs font-bold py-1">{{ $t("servosMid") }}</div>
                            <div class="text-center text-xs font-bold py-1">{{ $t("servosMax") }}</div>
                            <div v-for="ch in 4" :key="'ch' + ch" class="text-center text-xs font-bold py-1">
                                CH{{ ch }}
                            </div>
                            <div
                                v-for="i in auxChannelCount"
                                :key="'aux' + i"
                                class="text-center text-xs font-bold py-1"
                            >
                                A{{ i }}
                            </div>
                            <div class="text-center text-xs font-bold py-1">
                                {{ $t("servosRateAndDirection") }}
                            </div>

                            <!-- Data rows, in physical output order. Each row edits the
                                 firmware servo that output carries; servos the mixer
                                 doesn't drive come last, dimmed. -->
                            <template v-for="row in servoConfigRows" :key="row.slot ?? `unused-${row.target}`">
                                <div
                                    class="min-w-24 px-2 py-1 text-center text-sm whitespace-nowrap"
                                    :class="{ 'opacity-50': row.slot == null }"
                                >
                                    {{ row.label }}
                                </div>
                                <UInputNumber
                                    v-model="servoConfigs[row.target].min"
                                    :min="500"
                                    :max="2500"
                                    :step="1"
                                    size="xs"
                                    orientation="vertical"
                                    :format-options="{ useGrouping: false }"
                                    class="w-full"
                                    :disabled="isSaving"
                                    @change="onServoChange"
                                />
                                <UInputNumber
                                    v-model="servoConfigs[row.target].middle"
                                    :min="500"
                                    :max="2500"
                                    :step="1"
                                    size="xs"
                                    orientation="vertical"
                                    :format-options="{ useGrouping: false }"
                                    class="w-full"
                                    :disabled="isSaving"
                                    @change="onServoChange"
                                />
                                <UInputNumber
                                    v-model="servoConfigs[row.target].max"
                                    :min="500"
                                    :max="2500"
                                    :step="1"
                                    size="xs"
                                    orientation="vertical"
                                    :format-options="{ useGrouping: false }"
                                    class="w-full"
                                    :disabled="isSaving"
                                    @change="onServoChange"
                                />
                                <div v-for="ch in totalChannels" :key="'ch' + ch" class="flex justify-center">
                                    <input
                                        type="checkbox"
                                        class="size-4"
                                        :disabled="isSaving"
                                        :checked="servoConfigs[row.target].indexOfChannelToForward === ch - 1"
                                        :aria-label="
                                            $t('servosForwardChannel', {
                                                channel: ch,
                                                servo: row.slot == null ? row.label : row.slot + 1,
                                            })
                                        "
                                        @change="setChannelForward(row.target, ch - 1, $event)"
                                    />
                                </div>
                                <USelect
                                    v-model="servoConfigs[row.target].rate"
                                    :items="rateOptions"
                                    class="w-full"
                                    :disabled="isSaving"
                                    @change="onServoChange"
                                />
                            </template>
                        </div>
                    </div>

                    <p v-if="cliTargetMap" class="text-xs text-muted mt-2">
                        {{ $t("servosCliServoHint", { map: cliTargetMap }) }}
                    </p>

                    <div class="flex items-center gap-2 mt-3">
                        <USwitch v-model="liveMode" size="xs" :disabled="isSaving" />
                        <span class="text-sm">{{ $t("servosLiveMode") }}</span>
                    </div>
                </UiBox>

                <ServoMixerEditor
                    :rules="servoMixRules"
                    :mixer-mode="mixerMode"
                    :output-items="outputItems"
                    :cli-target-map="cliTargetMap"
                    :is-saving="isSaving"
                    :load-failed="mixerLoadFailed"
                    :forwarded-servos="forwardedServos"
                    @update:rules="onMixRuleChange"
                />

                <!-- Servo visualization bars, one per physical output, showing the
                     firmware servo that output carries on the active mixer. -->
                <UiBox :title="$t('servosText')" type="neutral" collapsible>
                    <ul class="grid grid-cols-8 gap-2 mb-1">
                        <li
                            v-for="i in 8"
                            :key="'title' + i"
                            class="text-center text-xs font-bold"
                            :class="{ 'opacity-50': slotServoValue(i - 1) == null }"
                            :title="$t(`servoNumber${i}`)"
                        >
                            {{ i }}
                        </li>
                    </ul>
                    <ul class="grid grid-cols-8 gap-2">
                        <li
                            v-for="i in 8"
                            :key="'bar' + i"
                            class="relative h-[100px]"
                            :class="{ 'opacity-40': slotServoValue(i - 1) == null }"
                            :style="{ '--bar-opacity': getBarOpacity(slotServoValue(i - 1) ?? 1500) }"
                        >
                            <div class="absolute inset-x-0 bottom-[45px] z-10 text-center text-[10px] font-bold">
                                {{ slotServoValue(i - 1) ?? "-" }}
                            </div>
                            <UProgress
                                orientation="vertical"
                                inverted
                                :model-value="getBarHeight(slotServoValue(i - 1) ?? 1000)"
                                :max="100"
                                color="warning"
                                size="2xl"
                                :ui="{
                                    root: '!w-full',
                                    base: '!w-full !rounded-md border border-(--ui-border)',
                                    indicator: '!rounded-none !transition-none opacity-(--bar-opacity)',
                                }"
                                class="h-full"
                            />
                        </li>
                    </ul>
                </UiBox>
            </div>
        </div>

        <!-- Save button toolbar -->
        <div v-if="isSupported" class="content_toolbar toolbar_fixed_bottom">
            <UButton
                :label="$t('save')"
                :disabled="(!configHasChanged && !mixerDirty) || rulesUnknown"
                :loading="isSaving"
                @click="saveServoConfig"
            />
        </div>
    </BaseTab>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted } from "vue";
import BaseTab from "./BaseTab.vue";
import WikiButton from "@/components/elements/WikiButton.vue";
import ServoMixerEditor from "./servos/ServoMixerEditor.vue";
import UiBox from "@/components/elements/UiBox.vue";
import { useTranslation } from "i18next-vue";
import { useFlightControllerStore } from "@/stores/fc";
import { gui_log } from "@/js/gui_log";
import { useTimeout } from "@/composables/useTimeout";
import { useServosData } from "@/composables/servos/useServosData";
import { useServosSave } from "@/composables/servos/useServosSave";
import { clamp } from "@/js/utils/common";
import {
    activeServoMixRules,
    forwardedServoTargets,
    servoMixRulesToSave,
    pwmSlotToServoIndex,
    servoLayoutOptions,
    servoOutputItems,
    usesCustomServoRules,
} from "@/js/utils/servoMixerModel";
import type { ServoConfig, ServoRule } from "@/stores/fc.types";

/** The editable part of a servo's FC config. */
type ServoEdit = Omit<ServoConfig, "reversedInputSources">;

const { t } = useTranslation();
const fcStore = useFlightControllerStore();

const isSupported = ref(false);
const liveMode = ref(false);
const servoConfigs = reactive<ServoEdit[]>([]);
const servoData = reactive<number[]>([]);
const originalConfigs = ref("");

// Custom servo mixer rules, staged locally until Save.
const servoMixRules = ref<ServoRule[]>([]);
const mixerDirty = ref(false);
// Set when MSP_SERVO_MIX_RULES couldn't be parsed: the FC's rules are unknown.
const mixerLoadFailed = ref(false);

const { addTimeout } = useTimeout();
const { loadServoConfigs, startPolling } = useServosData();
const {
    updateServos,
    saveServoConfig: persistServoConfig,
    isSaving,
} = useServosSave(marshalServoConfigs, () => {
    // Show the values that were saved. A live preview must not change the fields during an edit.
    servoConfigs.forEach((servo, i) => {
        const { min, middle, max } = fcStore.servoConfig[i];
        Object.assign(servo, { min, middle, max });
    });
    originalConfigs.value = JSON.stringify(servoConfigs);
    mixerDirty.value = false;
});

const totalChannels = computed(() => fcStore.rc?.active_channels || 8);
const auxChannelCount = computed(() => Math.max(0, totalChannels.value - 4));
const configHasChanged = computed(() => originalConfigs.value !== JSON.stringify(servoConfigs));
const mixerMode = computed(() => fcStore.mixerConfig.mixer);

// Rate options: 100% down to -100%, as {value, label} for USelect
const rateOptions = computed(() => {
    const opts: { value: number; label: string }[] = [];
    for (let i = 100; i > -101; i--) {
        opts.push({ value: i, label: `${t("servosRate")} ${i}%` });
    }
    return opts;
});

// Use the FC configuration so unsaved forwarding edits do not reorder the rows.
const layoutOptions = computed(() => servoLayoutOptions(fcStore));
const outputItems = computed(() => servoOutputItems(mixerMode.value, layoutOptions.value));

const servoConfigRows = computed(() =>
    outputItems.value
        .filter((item) => item.target < servoConfigs.length)
        .map((item) => ({
            ...item,
            label:
                item.slot == null
                    ? t("servosOutputUnusedCliServo", { index: item.target })
                    : t("servosMixerOutputServo", { index: item.slot + 1 }),
        })),
);

// The custom rule list only runs on CUSTOM_AIRPLANE / CUSTOM_TRI, so it is
// only shown and edited there.
const editsCustomRules = computed(() => usesCustomServoRules(mixerMode.value));
// The FC's custom rules couldn't be read: block Save only where they are in
// use, so a save can't overwrite them with an empty list.
const rulesUnknown = computed(() => editsCustomRules.value && mixerLoadFailed.value);

// The CLI servo and smix commands take the firmware servo index, not the
// output number the tab shows; spell out the mapping for the active mixer.
const cliTargetMap = computed(() =>
    outputItems.value
        .filter((item) => item.slot != null)
        .map((item) => `${t("servosMixerOutputServo", { index: (item.slot ?? 0) + 1 })} = ${item.target}`)
        .join(", "),
);

// Save sends the staged forwarding edits together with the rules.
const forwardedServos = computed(() => forwardedServoTargets(servoConfigs));

function onMixRuleChange(rules: ServoRule[]) {
    servoMixRules.value = rules;
    mixerDirty.value = true;
}

function loadServoMixRules() {
    servoMixRules.value = [];
    mixerDirty.value = false;
    mixerLoadFailed.value = fcStore.servoRulesParseOk === false;
    if (mixerLoadFailed.value) {
        if (editsCustomRules.value) {
            gui_log(t("servosMixerLoadFailed"));
        }
        return;
    }
    servoMixRules.value = activeServoMixRules(fcStore.servoRules);
}

// Firmware servo carried by physical output `slotIndex`; MSP_SERVO reports
// values by firmware servo index, so the bars read through this.
function slotServoValue(slotIndex: number) {
    const idx = pwmSlotToServoIndex(slotIndex, mixerMode.value, layoutOptions.value);
    return idx == null ? null : (servoData[idx] ?? 1500);
}

// Bar height as percentage (0-100) for UProgress
function getBarHeight(value: number) {
    const clamped = clamp(value - 1000, 0, 1000);
    return (clamped / 1000) * 100;
}

// Bar opacity string for CSS variable
function getBarOpacity(value: number) {
    const alpha = clamp((value - 1000) / 1000, 0, 1);
    return alpha.toFixed(2);
}

// Channel forward checkbox — only one per servo (radio-like behavior)
function setChannelForward(servoIndex: number, channelIndex: number, event: Event) {
    if ((event.target as HTMLInputElement).checked) {
        servoConfigs[servoIndex].indexOfChannelToForward = channelIndex;
    } else {
        servoConfigs[servoIndex].indexOfChannelToForward = 255;
    }
    onServoChange();
}

function onServoChange() {
    if (liveMode.value) {
        addTimeout("servos_update", () => updateServos(), 10);
    }
}

// Copy reactive servoConfigs into fcStore.servoConfig, keeping min <= middle <= max in [500, 2500] for MSP writes.
function marshalServoConfigs() {
    const SERVO_MIN = 500;
    const SERVO_MAX = 2500;

    for (let i = 0; i < servoConfigs.length; i++) {
        const src = servoConfigs[i];
        const cfg = fcStore.servoConfig[i];

        const min = clamp(Number.isFinite(src.min) ? src.min : SERVO_MIN, SERVO_MIN, SERVO_MAX);
        const max = Math.max(min, clamp(Number.isFinite(src.max) ? src.max : SERVO_MAX, SERVO_MIN, SERVO_MAX));
        const middle = clamp(Number.isFinite(src.middle) ? src.middle : min, min, max);

        cfg.min = min;
        cfg.middle = middle;
        cfg.max = max;
        cfg.rate = src.rate;
        cfg.indexOfChannelToForward = src.indexOfChannelToForward ?? 255;
    }
}

function updateServoData() {
    for (let i = 0; i < fcStore.servoData.length; i++) {
        servoData[i] = fcStore.servoData[i];
    }
}

function saveServoConfig() {
    if (rulesUnknown.value) {
        return;
    }
    // Validate edited rules before any configuration is sent.
    const mixerSave = mixerDirty.value ? servoMixRulesToSave(servoMixRules.value) : null;
    if (mixerSave && mixerSave.invalid.length > 0) {
        gui_log(t("servosMixerRulesInvalid", { rules: mixerSave.invalid.map((i) => i + 1).join(", ") }));
        return;
    }
    return persistServoConfig(mixerSave ? mixerSave.rules : null);
}

async function loadServoData() {
    if (!fcStore.config?.apiVersion) {
        isSupported.value = false;
        return;
    }

    try {
        await loadServoConfigs();
        initializeUI();
    } catch (e) {
        console.error("Failed to load servo configs", e);
        isSupported.value = false;
    }
}

function initializeUI() {
    if (fcStore.servoConfig.length === 0) {
        isSupported.value = false;
        return;
    }

    isSupported.value = true;

    servoConfigs.length = 0;
    for (let i = 0; i < 8; i++) {
        if (fcStore.servoConfig[i]) {
            servoConfigs.push({
                min: fcStore.servoConfig[i].min,
                middle: fcStore.servoConfig[i].middle,
                max: fcStore.servoConfig[i].max,
                rate: fcStore.servoConfig[i].rate,
                indexOfChannelToForward: fcStore.servoConfig[i].indexOfChannelToForward,
            });
        }
    }

    originalConfigs.value = JSON.stringify(servoConfigs);

    loadServoMixRules();

    startPolling(updateServoData);
}

onMounted(() => {
    loadServoData();
});
</script>
