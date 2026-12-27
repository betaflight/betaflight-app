<template>
    <BaseTab tab-name="flight_plan">
        <div class="content_wrapper">
            <!-- Title and Documentation -->
            <div class="cf_column">
                <div class="tab_title" v-html="$t('tabFlightPlan')"></div>
                <WikiButton docUrl="flight_plan" />
            </div>

            <p class="text-sm text-muted mb-2">{{ $t("flightPlanIntro") }}</p>

            <!-- The MAVLink link is optional and serves both views. -->
            <MavlinkLinkPanel class="mb-4" />

            <SubtabNav v-model="view" :items="viewItems" />

            <!-- Each view stays mounted once opened, so its map and inputs survive a change of view. -->
            <div
                v-show="view === 'plan'"
                role="tabpanel"
                :aria-label="$t('flightPlanViewPlan')"
                class="flex flex-col gap-6"
                data-testid="flight-plan-view-plan"
            >
                <p v-if="isConnected && !fcHasFlightPlan" class="text-sm text-muted" data-testid="flight-plan-no-msp">
                    {{ $t("flightPlanFCUnsupported") }}
                </p>

                <MavlinkPlanLoadedNotice />

                <!-- Top row: Map and Waypoint List (stretch to matching heights) -->
                <div class="grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-4">
                    <FlightPlanMap />
                    <WaypointList />
                </div>

                <!-- Full-width Elevation Profile -->
                <ElevationProfile />

                <MavlinkMissionPanel />
            </div>

            <!-- Mounted on first use: the Fly map and its location lookup don't start before that. -->
            <div
                v-if="flyOpened"
                v-show="view === 'fly'"
                role="tabpanel"
                :aria-label="$t('flightPlanViewFly')"
                class="flex flex-col gap-4"
                data-testid="flight-plan-view-fly"
            >
                <MavlinkGuidedPanel />
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div class="flex flex-col gap-4">
                        <MavlinkControlPanel />
                        <MavlinkVehicleMission />
                    </div>
                    <div class="flex flex-col gap-4">
                        <MavlinkTelemetryPanel />
                        <MavlinkStatusPanel />
                    </div>
                </div>
            </div>

            <MavlinkParamsPanel collapsible :default-open="false" class="mt-6" />
        </div>

        <!-- Waypoint Editor Dialog -->
        <WaypointEditor />

        <!-- Clear Confirmation Dialog -->
        <Dialog v-model="showClearDialog" :title="$t('flightPlanClearTitle')">
            <p>{{ $t("flightPlanConfirmClear") }}</p>
            <p v-if="canUseFC" class="mt-2" data-testid="flight-plan-clear-fc">{{ $t("flightPlanConfirmClearFC") }}</p>

            <template #footer>
                <div class="flex gap-2 justify-end">
                    <UButton variant="soft" color="neutral" @click="showClearDialog = false">
                        {{ $t("cancel") }}
                    </UButton>
                    <UButton color="error" @click="confirmClear">
                        {{ $t("flightPlanClearPlan") }}
                    </UButton>
                </div>
            </template>
        </Dialog>

        <!-- Load-from-FC Confirmation Dialog -->
        <Dialog v-model="showLoadPromptDialog" :title="$t('flightPlanLoadPromptTitle')" :closeable="false">
            <p v-html="$t('flightPlanLoadPromptBody')"></p>

            <template #footer>
                <div class="flex gap-2 justify-end">
                    <UButton variant="soft" color="neutral" @click="declineLoadFromFC">
                        {{ $t("flightPlanKeepLocal") }}
                    </UButton>
                    <UButton @click="confirmLoadFromFC">
                        {{ $t("flightPlanLoadFromFC") }}
                    </UButton>
                </div>
            </template>
        </Dialog>

        <!-- Bottom toolbar: the MSP transfer, which belongs to the plan -->
        <div v-if="view === 'plan'" class="content_toolbar toolbar_fixed_bottom">
            <UButton variant="soft" color="error" :disabled="isSaving" @click="handleClear">
                {{ $t("flightPlanClearPlan") }}
            </UButton>
            <UButton variant="soft" :disabled="!canUseFC || isSaving" @click="handleLoad">
                {{ $t("flightPlanLoadFromFC") }}
            </UButton>
            <UButton :disabled="!canUseFC" :loading="isSaving" @click="handleSave">
                {{ $t("flightPlanSaveToFC") }}
            </UButton>
        </div>
    </BaseTab>
</template>

<script setup lang="ts">
import { useSaving } from "@/composables/useSaving";
import { ref, computed, onMounted, watch } from "vue";
import { useTranslation } from "i18next-vue";
import BaseTab from "./BaseTab.vue";
import WikiButton from "@/components/elements/WikiButton.vue";
import Dialog from "@/components/elements/Dialog.vue";
import WaypointList from "./FlightPlan/WaypointList.vue";
import WaypointEditor from "./FlightPlan/WaypointEditor.vue";
import FlightPlanMap from "./FlightPlan/FlightPlanMap.vue";
import ElevationProfile from "./FlightPlan/ElevationProfile.vue";
import SubtabNav from "@/components/elements/SubtabNav.vue";
import MavlinkLinkPanel from "./mavlink/MavlinkLinkPanel.vue";
import MavlinkMissionPanel from "./mavlink/MavlinkMissionPanel.vue";
import MavlinkPlanLoadedNotice from "./mavlink/MavlinkPlanLoadedNotice.vue";
import MavlinkVehicleMission from "./mavlink/MavlinkVehicleMission.vue";
import MavlinkGuidedPanel from "./mavlink/MavlinkGuidedPanel.vue";
import MavlinkControlPanel from "./mavlink/MavlinkControlPanel.vue";
import MavlinkTelemetryPanel from "./mavlink/MavlinkTelemetryPanel.vue";
import MavlinkStatusPanel from "./mavlink/MavlinkStatusPanel.vue";
import MavlinkParamsPanel from "./mavlink/MavlinkParamsPanel.vue";
import { useMavlinkSettingsRead } from "@/composables/useMavlinkSettingsRead";
import { useMavlinkMissionAutoRead } from "@/composables/useMavlinkMissionAutoRead";
import { useMavlinkMissionStore } from "@/stores/mavlinkMission";
import { useMavlinkPlanReadStore } from "@/stores/mavlinkPlanRead";
import { useFlightPlan } from "@/composables/useFlightPlan";
import { useConnectionStore } from "@/stores/connection";
import { useDialogStore } from "@/stores/dialog";
import { useBuildOptions } from "@/composables/useBuildOptions";
import { gui_log } from "@/js/gui_log";
import { i18n } from "@/js/localization";

const { isSaving, runSave } = useSaving();
const { t } = useTranslation();

type View = "plan" | "fly";
/** The tab always opens in Plan; only the user changes the view. */
const view = ref<View>("plan");
const flyOpened = ref(false);
watch(view, (next) => {
    if (next === "fly") {
        flyOpened.value = true;
    }
});
const viewItems = computed(() => [
    { label: t("flightPlanViewPlan"), value: "plan" },
    { label: t("flightPlanViewFly"), value: "fly" },
]);

const { settled: settingsSettled } = useMavlinkSettingsRead();
useMavlinkMissionAutoRead({ settingsSettled, planWriteBusy: isSaving });
const mavlinkMission = useMavlinkMissionStore();

/**
 * Runs a save or clear over MSP. Afterwards the mission read over MAVLink may no longer be the stored plan,
 * also when the attempt failed part-way.
 */
function writeToFC(write: () => Promise<void>): Promise<boolean> {
    // Marked before the save is over for the automatic read, which waits for it: a read that starts after
    // the write answers for the plan as written, and clears the mark.
    return runSave(async () => {
        try {
            await write();
        } finally {
            mavlinkMission.markPossiblyOutdated();
        }
    });
}

const { loadFromFC, saveToFC, clearOnFC, clearPlan, loadPlan, waypoints } = useFlightPlan();
const connectionStore = useConnectionStore();
const { hasBuildOption } = useBuildOptions();
const showClearDialog = ref(false);
const dialogStore = useDialogStore();
// The load prompt waits while a global dialog (the problems report after a connect) is open.
const loadPromptPending = ref(false);
const showLoadPromptDialog = computed({
    get: () => loadPromptPending.value && dialogStore.activeDialog === null,
    set: (open: boolean) => {
        loadPromptPending.value = open;
    },
});

const isConnected = computed(() => connectionStore.connectionValid);
const fcHasFlightPlan = computed(() => hasBuildOption("USE_FLIGHT_PLAN"));
const canUseFC = computed(() => isConnected.value && fcHasFlightPlan.value);

// A vehicle's first mission goes into an empty editor once. It is considered when a read completes, and
// not before the local plan has loaded: until then the editor only looks empty.
const planRead = useMavlinkPlanReadStore();
const localPlanLoaded = ref(false);
watch(
    () => [mavlinkMission.readAt, localPlanLoaded.value] as const,
    ([readAt, loaded]) => {
        if (readAt !== null && loaded) {
            planRead.considerFirstLoad(isConnected.value);
        }
    },
);

onMounted(async () => {
    loadPlan();
    localPlanLoaded.value = true;

    if (canUseFC.value) {
        if (waypoints.value.length === 0) {
            await loadFromFC();
        } else {
            showLoadPromptDialog.value = true;
        }
    }
});

const handleSave = async () => {
    if (!canUseFC.value) {
        return;
    }
    await writeToFC(saveToFC);
};

const handleLoad = async () => {
    if (!canUseFC.value) {
        return;
    }
    await loadFromFC();
};

const handleClear = () => {
    if (waypoints.value.length === 0) {
        gui_log(i18n.getMessage("flightPlanNoWaypoints") || "No waypoints to clear");
        return;
    }

    showClearDialog.value = true;
};

const confirmClear = async () => {
    showClearDialog.value = false;
    if (canUseFC.value) {
        const confirmedUids = new Set(waypoints.value.map((wp) => wp.uid));
        if (!(await writeToFC(clearOnFC))) {
            return;
        }
        clearPlan(confirmedUids);
        return;
    }
    clearPlan();
};

const confirmLoadFromFC = async () => {
    showLoadPromptDialog.value = false;
    await loadFromFC();
};

const declineLoadFromFC = () => {
    showLoadPromptDialog.value = false;
};
</script>
