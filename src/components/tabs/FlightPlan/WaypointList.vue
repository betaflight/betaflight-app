<template>
    <UiBox :title="$t('flightPlanWaypointList')" type="neutral" collapsible class="waypoint-list">
        <div class="flex justify-end">
            <UTooltip :text="$t('flightPlanAddWaypoint')">
                <UButton
                    icon="i-lucide-plus"
                    size="xs"
                    :aria-label="$t('flightPlanAddWaypoint')"
                    @click="handleAddWaypoint"
                />
            </UTooltip>
        </div>

        <UiBox type="neutral" highlight class="mb-3" v-if="!waypoints.length">
            <p v-html="$t('flightPlanNoWaypoints')"></p>
        </UiBox>
        <!-- A row is selected with its button and moved with the arrow buttons, so the keyboard and a
             screen reader can do what a click and a drag do. -->
        <ol v-else class="waypoints" :aria-label="$t('flightPlanWaypointList')">
            <li
                v-for="(waypoint, index) in sortedWaypoints"
                :key="waypoint.uid"
                class="waypoint-item"
                :class="{
                    selected: selectedWaypointUid === waypoint.uid,
                    'drag-over': dragOverUid === waypoint.uid,
                }"
                draggable="true"
                data-testid="waypoint-item"
                @click="selectWaypoint(waypoint.uid)"
                @dragstart="handleDragStart($event, waypoint.uid)"
                @dragover="handleDragOver($event, waypoint.uid)"
                @dragleave="handleDragLeave($event)"
                @drop="handleDrop($event, waypoint.uid)"
                @dragend="handleDragEnd($event)"
            >
                <div class="waypoint-order" aria-hidden="true">{{ waypoint.order + 1 }}</div>
                <button
                    type="button"
                    class="waypoint-info"
                    :aria-pressed="selectedWaypointUid === waypoint.uid"
                    data-testid="waypoint-select"
                    @click.stop="selectWaypoint(waypoint.uid)"
                >
                    <span class="sr-only">{{ waypoint.order + 1 }}.</span>
                    <span class="waypoint-coords">
                        <template v-if="!hasWaypointPosition(waypoint.type)">
                            {{ getWaypointTypeLabel(waypoint.type) }}
                        </template>
                        <template v-else>
                            {{ waypoint.latitude.toFixed(6) }}°, {{ waypoint.longitude.toFixed(6) }}°
                        </template>
                    </span>
                    <span class="waypoint-details">
                        <template v-if="waypoint.type === 'alt_change'">
                            {{ $t("flightPlanTypeAltChange") }} → {{ formatAltitude(waypoint.altitude) }}
                            {{ $t("flightPlanAmsl") }}
                        </template>
                        <template v-else-if="waypoint.type === 'delay'">
                            {{ $t("flightPlanTypeDelay") }}: {{ roundMinutes(waypoint.duration) }}
                            {{ $t("flightPlanMinutesUnit") }}
                        </template>
                        <template v-else-if="waypoint.type === 'yaw_rate'">
                            {{ $t("flightPlanTypeYawRate") }}: {{ waypoint.speed }} {{ $t("flightPlanYawRateUnit") }}
                        </template>
                        <template v-else-if="waypoint.type === 'rtl'">
                            {{ $t("flightPlanRtlDetails") }}
                        </template>
                        <template v-else>
                            {{ formatAltitude(waypoint.altitude) }} {{ $t("flightPlanAmsl") }} -
                            {{ formatSpeed(waypoint.speed) }} -
                            {{ getWaypointTypeLabel(waypoint.type) }}
                            <span v-if="waypoint.type === 'hold'" class="hold-details">
                                ({{ roundMinutes(waypoint.duration) }} {{ $t("flightPlanMinutesUnit") }},
                                {{ getPatternLabel(waypoint.pattern) }})
                            </span>
                            <!-- The time another waypoint stays at its point before the flight goes on. -->
                            <span v-else-if="waypoint.duration > 0" class="hold-details" data-testid="waypoint-dwell">
                                ({{ $t("flightPlanDwell", { minutes: roundMinutes(waypoint.duration) }) }})
                            </span>
                        </template>
                    </span>
                </button>
                <div class="flex gap-1 flex-shrink-0">
                    <UTooltip v-for="action in rowActions(waypoint, index)" :key="action.name" :text="action.label">
                        <UButton
                            :icon="action.icon"
                            size="xs"
                            variant="soft"
                            :color="action.color"
                            :disabled="action.disabled"
                            :aria-label="action.label"
                            :data-testid="`waypoint-${action.name}`"
                            @click.stop="action.run()"
                        />
                    </UTooltip>
                </div>
            </li>
        </ol>
    </UiBox>

    <!-- Delete Confirmation Dialog -->
    <Dialog v-model="showDeleteDialog" :title="$t('flightPlanDeleteWaypointTitle')">
        <p v-html="$t('flightPlanDeleteWaypointConfirm')"></p>

        <template #footer>
            <div class="flex gap-2 justify-end">
                <UButton variant="soft" color="neutral" @click="showDeleteDialog = false">
                    {{ $t("cancel") }}
                </UButton>
                <UButton color="error" @click="confirmDelete">
                    {{ $t("delete") }}
                </UButton>
            </div>
        </template>
    </Dialog>
</template>

<script setup lang="ts">
import { onScopeDispose, ref } from "vue";
import Dialog from "@/components/elements/Dialog.vue";
import UiBox from "@/components/elements/UiBox.vue";
import { useTranslation } from "i18next-vue";
import { useFlightPlan, type Waypoint } from "@/composables/useFlightPlan";
import { roundMinutes, useFlightPlanUnits } from "@/composables/useFlightPlanUnits";
import { i18n } from "@/js/localization";

const {
    waypoints,
    sortedWaypoints,
    selectedWaypointUid,
    selectWaypoint,
    editWaypoint,
    openAddWaypoint,
    removeWaypoint,
    reorderWaypoints,
    moveWaypoint,
    getWaypointTypeLabel,
    hasWaypointPosition,
} = useFlightPlan();
const { formatAltitude, formatSpeed } = useFlightPlanUnits();

const { t } = useTranslation();

interface RowAction {
    name: string;
    icon: string;
    label: string;
    color: "primary" | "neutral" | "error";
    disabled: boolean;
    run: () => void;
}

/** A row's buttons, each named with the waypoint's number. */
function rowActions(waypoint: Waypoint, index: number): RowAction[] {
    const number = waypoint.order + 1;
    return [
        {
            name: "up",
            icon: "i-lucide-arrow-up",
            label: t("flightPlanMoveWaypointUp", { number }),
            color: "neutral",
            disabled: index === 0,
            run: () => moveWaypoint(waypoint.uid, -1),
        },
        {
            name: "down",
            icon: "i-lucide-arrow-down",
            label: t("flightPlanMoveWaypointDown", { number }),
            color: "neutral",
            disabled: index === sortedWaypoints.value.length - 1,
            run: () => moveWaypoint(waypoint.uid, 1),
        },
        {
            name: "edit",
            icon: "i-lucide-pencil",
            label: t("flightPlanEditWaypointNumber", { number }),
            color: "primary",
            disabled: false,
            run: () => handleEdit(waypoint.uid),
        },
        {
            name: "delete",
            icon: "i-lucide-trash-2",
            label: t("flightPlanDeleteWaypointNumber", { number }),
            color: "error",
            disabled: false,
            run: () => handleRemove(waypoint.uid),
        },
    ];
}

const showDeleteDialog = ref(false);
const waypointToDelete = ref<string | null>(null);

// Drag and drop state
const draggedUid = ref<string | null>(null);
const dragOverUid = ref<string | null>(null);
let dragStartTimeout: ReturnType<typeof setTimeout> | null = null;

const handleAddWaypoint = () => {
    openAddWaypoint();
};

const handleEdit = (uid: string) => {
    editWaypoint(uid);
};

const handleRemove = (uid: string) => {
    waypointToDelete.value = uid;
    showDeleteDialog.value = true;
};

const confirmDelete = () => {
    if (waypointToDelete.value) {
        removeWaypoint(waypointToDelete.value);
        waypointToDelete.value = null;
    }
    showDeleteDialog.value = false;
};

const getPatternLabel = (pattern: string) => {
    const labels: Record<string, string | undefined> = {
        none: i18n.getMessage("flightPlanPatternNone"),
        circle: i18n.getMessage("flightPlanPatternCircle"),
        figure8: i18n.getMessage("flightPlanPatternFigure8"),
        orbit: i18n.getMessage("flightPlanPatternOrbit"),
    };
    return labels[pattern] || pattern;
};

// Drag and drop handlers
const handleDragStart = (event: DragEvent, uid: string) => {
    draggedUid.value = uid;
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", uid);
    }

    // Capture element synchronously before setTimeout (event.currentTarget becomes null inside timeout)
    const el = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;

    // Add a slight delay to allow the drag to start before styling changes
    if (dragStartTimeout !== null) {
        clearTimeout(dragStartTimeout);
    }
    dragStartTimeout = setTimeout(() => {
        dragStartTimeout = null;
        if (el) {
            el.classList.add("dragging");
        }
    }, 0);
};

onScopeDispose(() => {
    if (dragStartTimeout !== null) {
        clearTimeout(dragStartTimeout);
        dragStartTimeout = null;
    }
});

const handleDragOver = (event: DragEvent, uid: string) => {
    event.preventDefault();
    if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "move";
    }

    if (draggedUid.value !== uid) {
        dragOverUid.value = uid;
    }
};

const handleDragLeave = (event: DragEvent) => {
    // Only clear dragOver if we're leaving the waypoint item entirely
    const item = event.currentTarget;
    if (item instanceof Node && event.relatedTarget instanceof Node && item.contains(event.relatedTarget)) {
        return;
    }
    dragOverUid.value = null;
};

const handleDrop = (event: DragEvent, targetUid: string) => {
    event.preventDefault();

    if (draggedUid.value && draggedUid.value !== targetUid) {
        reorderWaypoints(draggedUid.value, targetUid);
    }

    // Clean up
    draggedUid.value = null;
    dragOverUid.value = null;
};

const handleDragEnd = (event: DragEvent) => {
    if (event.currentTarget instanceof HTMLElement) {
        event.currentTarget.classList.remove("dragging");
    }
    draggedUid.value = null;
    dragOverUid.value = null;
};
</script>

<style lang="less">
.waypoint-list {
    .note {
        padding: 1rem;
        text-align: center;
        color: var(--surface-700);
        font-style: italic;
    }

    .waypoint-item {
        display: flex;
        align-items: center;
        padding: 0.5rem;
        background: var(--surface-50);
        border-bottom: 1px solid var(--surface-500);
        color: var(--text);
        cursor: grab;
        transition:
            background 0.2s,
            opacity 0.2s,
            transform 0.2s;
    }

    .waypoint-item:active {
        cursor: grabbing;
    }

    .waypoint-item.dragging {
        opacity: 0.4;
    }

    .waypoint-item.drag-over {
        border-top: 3px solid var(--primary-500);
        transform: translateY(2px);
    }

    .waypoint-item:first-child {
        border-start-start-radius: 8px;
        border-start-end-radius: 8px;
    }

    .waypoint-item:last-child {
        border-end-start-radius: 8px;
        border-end-end-radius: 8px;
        border-bottom: none;
    }

    .waypoint-item:hover {
        background: var(--surface-100);
    }

    .waypoint-item.selected {
        background: var(--primary-500);
        border-inline-start: 3px solid var(--primary-700);
    }

    /* Text on the primary yellow is the palette's darkest primary, in both themes: white on it is 1.7:1. */
    .waypoint-item.selected .waypoint-order {
        background: var(--color-primary-950);
        color: var(--color-primary-100);
    }

    .waypoint-item.selected .waypoint-coords,
    .waypoint-item.selected .waypoint-details {
        color: var(--color-primary-950);
    }

    .waypoint-order {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: var(--primary-500);
        color: var(--color-primary-950);
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: bold;
        margin-inline-end: 0.75rem;
        flex-shrink: 0;
    }

    .waypoints {
        list-style: none;
        margin: 0;
        padding: 0;
    }

    .waypoint-info {
        flex: 1;
        min-width: 0;
        text-align: start;
        cursor: inherit;
        border-radius: 0.25rem;
    }

    /* A box shadow: main.less removes every outline. */
    .waypoint-info:focus-visible {
        box-shadow: 0 0 0 2px var(--ui-border-inverted);
    }

    .waypoint-coords,
    .waypoint-details {
        display: block;
    }

    .waypoint-coords {
        font-size: 0.85rem;
        color: var(--text);
        font-weight: 500;
    }

    .waypoint-details {
        font-size: 0.75rem;
        color: var(--surface-900);
        margin-top: 0.2rem;
    }

    .hold-details {
        font-style: italic;
    }
}
</style>
