<template>
    <UTooltip v-model:open="open" :delayDuration="0" arrow :content="{ side: tooltipSide }">
        <!-- Reachable with the keyboard, where focus opens the help, and by touch, where a tap does. Not a
             button element: the icon also sits inside buttons. A tap or click stays with the icon. -->
        <span
            role="button"
            tabindex="0"
            :aria-label="$t('helpIconLabel')"
            class="inline-flex p-0.5 rounded-full hover:bg-neutral-100/30 cursor-pointer duration-100 w-fit"
            data-testid="help-icon"
            @click.stop="open = true"
            @keydown.enter.stop.prevent="open = !open"
            @keydown.space.stop.prevent="open = !open"
        >
            <UIcon name="i-lucide-circle-question-mark" class="size-4" aria-hidden="true" />
        </span>
        <template #content>
            <div v-html="text"></div>
        </template>
    </UTooltip>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useLocale } from "@nuxt/ui/composables";

defineProps({
    text: {
        type: String,
        required: true,
    },
});

// Reka UI builds the popper placement from `side` verbatim and never mirrors it, so an
// explicit horizontal side has to be flipped by hand for RTL languages.
const open = ref(false);

const { dir } = useLocale();
const tooltipSide = computed(() => (dir.value === "rtl" ? "left" : "right"));
</script>
