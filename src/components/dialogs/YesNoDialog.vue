<template>
    <UModal :open="open" :title="title" :close="false" :dismissible="false">
        <template #body>
            <div v-html="text"></div>
            <UCheckbox v-if="checkboxText" v-model="checked" :label="checkboxText" size="sm" class="mt-4" />
        </template>
        <template #footer>
            <div class="flex gap-2 justify-end w-full">
                <UButton
                    :color="destructive ? 'primary' : 'neutral'"
                    :variant="destructive ? 'solid' : 'soft'"
                    @click="$emit('no', checked)"
                >
                    {{ noText }}
                </UButton>
                <UButton :color="destructive ? 'error' : 'primary'" @click="$emit('yes', checked)">{{
                    yesText
                }}</UButton>
            </div>
        </template>
    </UModal>
</template>

<script setup lang="ts">
import { ref } from "vue";

defineProps({
    title: String,
    text: String,
    yesText: String,
    noText: String,
    destructive: Boolean,
    /** Optional checkbox under the text; its state is passed with the yes/no event. */
    checkboxText: String,
});

defineEmits(["yes", "no"]);

const open = ref(false);
const checked = ref(false);

const show = () => {
    checked.value = false;
    open.value = true;
};

const close = () => {
    open.value = false;
};

defineExpose({
    show,
    close,
});
</script>
