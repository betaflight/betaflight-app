<template>
    <!-- A question with a way out and one action. A click outside, Escape and the first button all cancel. -->
    <Dialog :model-value="open" :title="title" :closeable="closeable" @update:model-value="$emit('cancel')">
        <slot></slot>
        <template #footer>
            <div class="flex flex-wrap gap-2 justify-end">
                <UButton variant="soft" color="neutral" :data-testid="cancelTestid" @click="$emit('cancel')">
                    {{ cancelLabel ?? $t("cancel") }}
                </UButton>
                <slot name="actions"></slot>
                <!-- Without a label there is nothing to confirm, and the one button closes. -->
                <UButton
                    v-if="confirmLabel"
                    :color="color"
                    :disabled="disabled"
                    :data-testid="confirmTestid"
                    @click="$emit('confirm')"
                >
                    {{ confirmLabel }}
                </UButton>
            </div>
        </template>
    </Dialog>
</template>

<script setup lang="ts">
import Dialog from "./Dialog.vue";

withDefaults(
    defineProps<{
        open: boolean;
        title: string;
        confirmLabel?: string;
        cancelLabel?: string;
        color?: "primary" | "error" | "warning";
        disabled?: boolean;
        closeable?: boolean;
        cancelTestid?: string;
        confirmTestid?: string;
    }>(),
    { color: "primary", closeable: true, confirmLabel: undefined, cancelLabel: undefined },
);
defineEmits<{ cancel: []; confirm: [] }>();
</script>
