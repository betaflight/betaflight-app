<template>
    <div id="firmware-virtual-option" :style="{ display: isVirtual ? 'block' : 'none' }">
        <USelect
            :items="firmwareVersions"
            v-model="selectedVersion"
            size="sm"
            class="sm:min-w-64 min-w-full"
            @update:modelValue="updateValue"
            :ui="{
                content: 'max-h-96',
            }"
        />
    </div>
</template>

<script lang="ts">
import { defineComponent, ref, watch } from "vue";
import { VIRTUAL_FIRMWARE_VERSIONS } from "../../js/virtualFirmwareVersions";

export default defineComponent({
    props: {
        modelValue: {
            type: String,
            default: "1.47.0",
        },
        isVirtual: {
            type: Boolean,
            default: true,
        },
    },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
        const selectedVersion = ref(props.modelValue);

        watch(
            () => props.modelValue,
            (v) => {
                selectedVersion.value = v;
            },
        );

        const updateValue = (value: string) => {
            emit("update:modelValue", value);
        };

        const firmwareVersions = VIRTUAL_FIRMWARE_VERSIONS;

        return {
            firmwareVersions,
            updateValue,
            selectedVersion,
        };
    },
});
</script>
