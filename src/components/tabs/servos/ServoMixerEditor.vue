<!--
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
-->

<template>
    <UiBox v-if="builtinRules || custom" :title="$t('servosMixerRulesTitle')" type="neutral" collapsible>
        <p class="text-sm text-muted mb-2">{{ $t("servosMixerRulesDesc") }}</p>
        <p v-if="cliTargetMap" class="text-xs text-muted mb-2">
            {{ $t("servosMixerCliHint", { map: cliTargetMap }) }}
        </p>
        <p v-if="builtinRules" class="text-xs text-muted mb-1">{{ $t("servosMixerBuiltinHint") }}</p>
        <UiBox v-else-if="loadFailed" type="error" highlight>
            <p>{{ $t("servosMixerLoadFailed") }}</p>
        </UiBox>
        <div ref="editor">
            <div v-if="visibleRules.length" class="overflow-x-auto">
                <div
                    class="grid items-center gap-x-2 gap-y-1 min-w-0 text-sm"
                    :style="{
                        gridTemplateColumns:
                            '2rem 9rem 7rem 10rem repeat(4, minmax(4rem, 1fr))' + (custom ? ' 7rem 2rem' : ''),
                    }"
                >
                    <div class="text-center text-xs font-bold py-1">#</div>
                    <div class="text-center text-xs font-bold py-1">{{ $t("servosMixerOutput") }}</div>
                    <div class="flex items-center justify-center gap-1 text-xs font-bold py-1">
                        {{ $t("servosMixerRole") }}
                        <HelpIcon :text="$t('servosMixerRoleHelp')" />
                    </div>
                    <div class="text-center text-xs font-bold py-1">{{ $t("servosMixerInput") }}</div>
                    <div
                        v-for="field in fields"
                        :key="field.key"
                        class="flex items-center justify-center gap-1 text-xs font-bold py-1"
                    >
                        {{ $t(field.label) }}
                        <HelpIcon v-if="field.key === 'speed'" :text="$t('servosMixerSpeedHelp')" />
                    </div>
                    <template v-if="custom">
                        <div class="flex items-center justify-center gap-1 text-xs font-bold py-1">
                            {{ $t("servosMixerBox") }}
                            <HelpIcon :text="$t('servosMixerBoxHelp')" />
                        </div>
                        <div></div>
                    </template>
                    <template v-for="(rule, idx) in visibleRules" :key="idx">
                        <div class="text-center text-muted py-1">{{ idx + 1 }}</div>
                        <USelect
                            v-if="custom"
                            :model-value="rule.target"
                            :aria-label="ruleFieldLabel(idx, 'servosMixerOutput')"
                            :items="servoMixOutputItems"
                            size="xs"
                            class="w-full"
                            :disabled="locked"
                            @update:model-value="updateRule(idx, { target: $event })"
                        />
                        <div v-else class="truncate">
                            {{ servoMixOutputItems.find((item) => item.value === rule.target)?.label }}
                        </div>
                        <div class="text-center">{{ roleLabel(rule.target) }}</div>
                        <template v-if="custom">
                            <USelect
                                :model-value="rule.input"
                                :aria-label="ruleFieldLabel(idx, 'servosMixerInput')"
                                :items="servoMixInputItems"
                                size="xs"
                                class="w-full"
                                :disabled="locked"
                                @update:model-value="updateRule(idx, { input: $event })"
                            />
                            <UInputNumber
                                v-for="field in fields"
                                :key="field.key"
                                :model-value="rule[field.key]"
                                :aria-label="ruleFieldLabel(idx, field.label)"
                                :min="field.min"
                                :max="field.max"
                                size="xs"
                                orientation="vertical"
                                :format-options="{ useGrouping: false }"
                                class="w-full"
                                :disabled="locked"
                                @update:model-value="updateRule(idx, { [field.key]: $event })"
                            />
                            <USelect
                                :model-value="rule.box"
                                :aria-label="ruleFieldLabel(idx, 'servosMixerBox')"
                                :items="servoMixBoxItems"
                                size="xs"
                                class="w-full"
                                :disabled="locked"
                                @update:model-value="updateRule(idx, { box: $event })"
                            />
                            <UButton
                                icon="i-lucide-x"
                                color="error"
                                variant="ghost"
                                size="xs"
                                :title="$t('servosMixerDeleteRule')"
                                :aria-label="ruleFieldLabel(idx, 'servosMixerDeleteRule')"
                                :data-rule-delete="idx"
                                :disabled="locked"
                                @click="removeServoMixRule(idx)"
                            />
                        </template>
                        <template v-else>
                            <div class="truncate">{{ SERVO_MIX_INPUT_LABELS[rule.input] }}</div>
                            <div v-for="field in fields" :key="field.key" class="text-center">
                                {{ rule[field.key] }}
                            </div>
                        </template>
                    </template>
                </div>
            </div>
            <div v-else-if="!loadFailed" class="text-sm text-muted italic py-2 text-center">
                {{ $t("servosMixerNoRules") }}
            </div>
            <div v-if="custom" class="flex flex-wrap items-center gap-2 mt-3">
                <UButton
                    :label="$t('servosMixerAddRule')"
                    icon="i-lucide-plus"
                    size="xs"
                    variant="outline"
                    data-rule-add
                    :disabled="rules.length >= MAX_SERVO_RULES || locked"
                    @click="addServoMixRule"
                />
                <div class="flex items-center gap-1">
                    <UButton
                        :label="$t(airplane ? 'servosMixerFromAirplane' : 'servosMixerFromTri')"
                        icon="i-lucide-copy"
                        size="xs"
                        variant="outline"
                        :disabled="locked || rules.length > 0"
                        @click="copyPreset"
                    />
                    <HelpIcon :text="$t(airplane ? 'servosMixerFromAirplaneHelp' : 'servosMixerFromTriHelp')" />
                </div>
                <template v-if="airplane">
                    <UButton
                        v-for="template in SERVO_MIX_TEMPLATES"
                        :key="template.labelKey"
                        :label="$t(template.labelKey)"
                        icon="i-lucide-plus"
                        size="xs"
                        variant="outline"
                        :disabled="locked"
                        @click="addTemplate(template)"
                    />
                </template>
                <span v-if="!loadFailed" class="text-xs text-muted ml-auto"
                    >{{ rules.length }} / {{ MAX_SERVO_RULES }}</span
                >
            </div>
            <UiBox v-if="templateError" type="error" highlight>
                <p role="alert">{{ templateError }}</p>
            </UiBox>
        </div>
    </UiBox>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useTranslation } from "i18next-vue";
import HelpIcon from "@/components/elements/HelpIcon.vue";
import UiBox from "@/components/elements/UiBox.vue";
import { useFlightControllerStore } from "@/stores/fc";
import type { ServoRule } from "@/stores/fc.types";
import {
    MAX_SERVO_RULES,
    MIXER_IDS,
    SERVO_NAMES,
    SERVO_MIX_INPUT_LABELS,
    SERVO_MIX_BOX_NAMES,
    SERVO_MIX_INPUT_STABILIZED_THROTTLE,
    SERVO_MIX_MIN,
    SERVO_MIX_MAX,
    SERVO_MIX_RATE_MIN,
    SERVO_MIX_RATE_MAX,
    SERVO_MIX_TEMPLATES,
    builtinServoMixRules,
    makeServoMixRule,
    planServoMixTemplate,
    servoOutputRole,
    usesCustomServoRules,
    type ServoMixTemplate,
    type ServoOutputItem,
} from "@/js/utils/servoMixerModel";

const props = defineProps<{
    rules: ServoRule[];
    mixerMode: number;
    outputItems: ServoOutputItem[];
    cliTargetMap: string;
    isSaving: boolean;
    loadFailed: boolean;
    forwardedServos: number[];
}>();
const emit = defineEmits<{ "update:rules": [rules: ServoRule[]] }>();
const { t } = useTranslation();
const fcStore = useFlightControllerStore();
const editor = ref<HTMLElement>();
const templateError = ref("");
const custom = computed(() => usesCustomServoRules(props.mixerMode));
const airplane = computed(() => props.mixerMode === MIXER_IDS.CUSTOM_AIRPLANE);
const locked = computed(() => props.isSaving || props.loadFailed);

// Omit the throttle servo for combustion engines from both the display and preset copy.
function presetRules(mixer: number) {
    return builtinServoMixRules(mixer)?.filter((rule) => rule.input !== SERVO_MIX_INPUT_STABILIZED_THROTTLE);
}
const builtinRules = computed(() => presetRules(props.mixerMode));
const visibleRules = computed(() => builtinRules.value ?? props.rules);
const fields = [
    { key: "rate", label: "servosMixerRate", min: SERVO_MIX_RATE_MIN, max: SERVO_MIX_RATE_MAX },
    { key: "speed", label: "servosMixerSpeed", min: 0, max: 255 },
    { key: "min", label: "servosMixerMin", min: SERVO_MIX_MIN, max: SERVO_MIX_MAX },
    { key: "max", label: "servosMixerMax", min: SERVO_MIX_MIN, max: SERVO_MIX_MAX },
] as const;

function roleLabel(target: number) {
    const role = servoOutputRole(visibleRules.value, target, props.mixerMode);
    return role ? t(`servosMixerRole_${role}`) : "";
}

// A rule applies to all outputs carrying its target. List each target once.
const servoMixOutputItems = computed(() =>
    props.outputItems
        .filter((item, i, items) => items.findIndex((other) => other.target === item.target) === i)
        .map(({ target, slot }) => ({
            value: target,
            label:
                slot == null
                    ? t("servosMixerOutputNotDriven", { name: SERVO_NAMES[target] })
                    : t("servosMixerOutputServo", { index: slot + 1 }),
            disabled: slot == null,
        })),
);
const servoMixInputItems = SERVO_MIX_INPUT_LABELS.map((label, i) => ({ value: i, label }));
const servoMixBoxItems = computed(() => [
    { value: 0, label: t("servosMixerBoxAlways") },
    ...SERVO_MIX_BOX_NAMES.map((label, i) => ({
        value: i + 1,
        label,
        disabled: !fcStore.auxConfig.includes(label),
    })),
]);

function ruleFieldLabel(ruleIndex: number, fieldKey: string) {
    return t("servosMixerRuleFieldLabel", { index: ruleIndex + 1, field: t(fieldKey) });
}

function setRules(rules: ServoRule[]) {
    templateError.value = "";
    emit("update:rules", rules);
}

function updateRule(idx: number, patch: Partial<ServoRule>) {
    setRules(props.rules.map((rule, i) => (i === idx ? { ...rule, ...patch } : rule)));
}

function addServoMixRule() {
    const driven = servoMixOutputItems.value.filter((item) => !item.disabled);
    const used = new Set(props.rules.map((rule) => rule.target));
    const target = driven.find((item) => !used.has(item.value)) ?? driven[0];
    if (target && props.rules.length < MAX_SERVO_RULES) {
        setRules([...props.rules, makeServoMixRule(target.value, 0, 100)]);
    }
}

async function copyPreset() {
    // The matching preset and custom mixer have the same output order.
    const rules = presetRules(airplane.value ? MIXER_IDS.AIRPLANE : MIXER_IDS.TRI);
    if (rules && !props.rules.length) {
        setRules(rules);
        await nextTick();
        editor.value?.querySelector<HTMLElement>("[data-rule-add]")?.focus();
    }
}

function addTemplate(template: ServoMixTemplate) {
    const plan = planServoMixTemplate(props.rules, template, props.forwardedServos);
    if (plan.ok) {
        setRules([...props.rules, ...plan.rules]);
    } else {
        templateError.value = t(plan.errorKey, plan.errorParams);
    }
}

// Keep keyboard focus on the next Delete button, the previous one or Add rule.
async function removeServoMixRule(idx: number) {
    setRules(props.rules.filter((_, i) => i !== idx));
    await nextTick();
    const next = Math.min(idx, props.rules.length - 1);
    const selector = next >= 0 ? `[data-rule-delete="${next}"]` : "[data-rule-add]";
    editor.value?.querySelector<HTMLElement>(selector)?.focus();
}
</script>
