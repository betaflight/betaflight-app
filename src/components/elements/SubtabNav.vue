<template>
    <div ref="root" class="subtab-nav">
        <UTabs
            :items="items"
            :model-value="modelValue"
            :content="false"
            color="primary"
            variant="link"
            @update:model-value="$emit('update:modelValue', $event)"
        />
    </div>
</template>

<script lang="ts">
import { defineComponent, nextTick, onMounted, ref, watch } from "vue";
import type { PropType } from "vue";
import type { TabsItem } from "@nuxt/ui";

export default defineComponent({
    name: "SubtabNav",
    props: {
        items: {
            type: Array as PropType<TabsItem[]>,
            required: true,
        },
        modelValue: {
            type: String,
            required: true,
        },
        /**
         * The id of the element each tab shows, by the tab's value. The tabs are drawn without panels of
         * their own, so nothing tells assistive technology which part of the page a tab controls: with
         * this, each tab names its panel (aria-controls) and each panel is named by its tab
         * (aria-labelledby). A panel that is not on the page yet is linked once it is.
         */
        panels: {
            type: Object as PropType<Record<string, string>>,
            default: undefined,
        },
    },
    emits: ["update:modelValue"],
    setup(props) {
        const root = ref<HTMLElement | null>(null);

        function linkPanels(): void {
            if (!props.panels) {
                return;
            }
            const tabs = root.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [];
            props.items.forEach((item, index) => {
                const tab = tabs[index];
                const panel = document.getElementById(props.panels?.[String(item.value)] ?? "");
                if (tab?.id && panel) {
                    tab.setAttribute("aria-controls", panel.id);
                    panel.setAttribute("aria-labelledby", tab.id);
                }
            });
        }

        onMounted(linkPanels);
        // After the tabs are drawn again, and after a panel that is built on first use exists.
        watch(
            () => [props.modelValue, props.items, props.panels],
            () => void nextTick(linkPanels),
        );

        return { root };
    },
});
</script>

<style lang="less">
.subtab-nav {
    width: calc(100% - 22px);
    margin-bottom: 6px;
}
</style>
