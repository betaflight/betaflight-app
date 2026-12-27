<template>
    <UTooltip v-model:open="open" :delayDuration="0" arrow :content="{ side: tooltipSide }">
        <!-- Reachable with the keyboard, where focus opens the help, and by touch, where a tap does. Not a
             button element: the icon also sits inside buttons. A tap or click stays with the icon. Enter
             and Space only open: focus has opened the help already, and Escape or leaving closes it.
             The focus ring is a box shadow, since main.less removes every outline. -->
        <span
            role="button"
            tabindex="0"
            :aria-label="name"
            class="inline-flex p-0.5 rounded-full hover:bg-neutral-100/30 focus-visible:ring-2 focus-visible:ring-inverted cursor-pointer duration-100 w-fit"
            data-testid="help-icon"
            @click.stop="open = true"
            @keydown.enter.stop.prevent="open = true"
            @keydown.space.stop.prevent="open = true"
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
import { i18n } from "@/js/localization";

const props = defineProps({
    text: {
        type: String,
        required: true,
    },
    /** What the help is about (a label or title, which may hold markup), for the icon's name. */
    subject: {
        type: String,
        default: "",
    },
});

const open = ref(false);

// Not $t: the icon is also used in windows that install no i18n plugin.
const name = computed(() => {
    const subject = props.subject
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return subject ? i18n.getMessage("helpIconLabelFor", { subject }) : i18n.getMessage("helpIconLabel");
});

// Reka UI builds the popper placement from `side` verbatim and never mirrors it, so an
// explicit horizontal side has to be flipped by hand for RTL languages.
const { dir } = useLocale();
const tooltipSide = computed(() => (dir.value === "rtl" ? "left" : "right"));
</script>
