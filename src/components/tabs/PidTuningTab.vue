<template>
    <BaseTab tab-name="pid_tuning">
        <div class="content_wrapper">
            <div class="tab_title">{{ $t("tabPidTuning") }}</div>
            <WikiButton docUrl="pid_tuning" />

            <div class="flex items-start gap-3 flex-wrap mb-2">
                <!-- Profile Selector -->
                <div v-if="['pid', 'filter'].includes(activeSubtab)" class="flex flex-col gap-1 min-w-[130px]">
                    <SettingRow :label="$t('pidTuningProfile')" :help="$t('pidTuningProfileTip')">
                        <USelect
                            v-model="currentProfile"
                            :items="profileItems"
                            class="min-w-20"
                            :disabled="hasEdits || isSaving || isLoading || reloadFailed"
                            @update:model-value="onProfileChange"
                        />
                    </SettingRow>
                </div>

                <!-- Rate Profile Selector -->
                <div v-if="activeSubtab === 'rates'" class="flex flex-col gap-1 min-w-[130px]">
                    <SettingRow :label="$t('pidTuningRateProfile')" :help="$t('pidTuningRateProfileTip')">
                        <USelect
                            v-model="currentRateProfile"
                            :items="rateProfileItems"
                            class="min-w-20"
                            :disabled="hasEdits || isSaving || isLoading || reloadFailed"
                            @update:model-value="onRateProfileChange"
                        />
                    </SettingRow>
                </div>

                <!-- PSAS Profile Selector -->
                <div v-if="activeSubtab === 'psas'" class="flex flex-col gap-1 min-w-[130px]">
                    <SettingRow :label="$t('pidTuningPsasProfile')" :help="$t('pidTuningPsasProfileHelp')">
                        <USelect
                            v-model="currentPsasProfile"
                            :items="psasProfileItems"
                            class="min-w-20"
                            :disabled="hasEdits || isSaving || isLoading || reloadFailed"
                            :aria-label="$t('pidTuningPsasProfile')"
                            @update:model-value="onPsasProfileChange"
                        />
                    </SettingRow>
                </div>

                <div>
                    <!-- Profile Name (API 1.45+) -->
                    <SettingRow v-if="showProfileName" :label="$t('pidProfileName')" :help="$t('pidProfileNameHelp')">
                        <UInput v-model="localProfileName" maxlength="8" class="w-28" />
                    </SettingRow>
                    <!-- Rate Profile Name (API 1.45+) -->
                    <SettingRow
                        v-if="showRateProfileName"
                        :label="$t('rateProfileName')"
                        :help="$t('rateProfileNameHelp')"
                    >
                        <UInput v-model="localRateProfileName" maxlength="8" class="w-28" />
                    </SettingRow>
                    <SettingRow
                        v-if="showPsasProfileName"
                        :label="$t('psasProfileName')"
                        :help="$t('psasProfileNameHelp')"
                    >
                        <UInput
                            v-model="localPsasProfileName"
                            maxlength="8"
                            class="w-28"
                            :disabled="isLoading"
                            :aria-label="$t('psasProfileName')"
                        />
                    </SettingRow>
                </div>

                <!-- Header Buttons (scoped per subtab) -->
                <div class="flex gap-2 flex-wrap ml-auto">
                    <UButton
                        v-if="activeSubtab === 'pid'"
                        :label="$t('pidTuningCopyProfile')"
                        color="neutral"
                        variant="outline"
                        @click="copyProfile"
                        :disabled="isSaving || isLoading || reloadFailed || copyInFlight"
                    />
                    <UButton
                        v-if="activeSubtab === 'rates'"
                        :label="$t('pidTuningCopyRateProfile')"
                        color="neutral"
                        variant="outline"
                        @click="copyRateProfile"
                        :disabled="isSaving || isLoading || reloadFailed || copyInFlight"
                    />
                    <UButton
                        v-if="activeSubtab === 'pid'"
                        :label="$t('pidTuningResetPidProfile')"
                        color="neutral"
                        variant="outline"
                        :disabled="hasEdits || isSaving || isLoading || reloadFailed"
                        @click="resetProfile"
                    />
                    <UButton
                        v-if="activeSubtab === 'pid'"
                        :label="showAllPids ? $t('pidTuningHideUnusedPids') : $t('pidTuningShowAllPids')"
                        color="neutral"
                        variant="outline"
                        @click="toggleShowAllPids"
                    />
                    <UButton
                        v-if="activeSubtab === 'psas'"
                        :label="$t('pidTuningCopyPsasProfile')"
                        color="neutral"
                        variant="outline"
                        @click="copyPsasProfile"
                        :disabled="isSaving || isLoading || reloadFailed || copyInFlight"
                    />
                    <UButton
                        v-if="activeSubtab === 'psas'"
                        :label="$t('pidTuningResetPsasProfile')"
                        color="neutral"
                        variant="outline"
                        :disabled="hasEdits || isSaving || isLoading || reloadFailed"
                        @click="resetPsasProfile"
                    />
                </div>
            </div>

            <!-- Sub-tab Navigation -->
            <SubtabNav :items="subtabItems" v-model="activeSubtab" />

            <!-- Tab Content -->
            <div class="tabarea">
                <!-- Each save write encodes the live store when it is sent, so an edit made while
                     the writes are in flight (e.g. a filter slider switched ON) would partly reach
                     the FC. Lock the sub-tabs until the save is done. -->
                <form name="pid-tuning" id="pid-tuning" :inert="isSaving || isLoading || reloadFailed">
                    <PidSubTab
                        ref="pidSubTab"
                        v-if="activeSubtab === 'pid'"
                        :expert-mode="expertModeEnabled"
                        :show-all-pids="showAllPids"
                    />
                    <RatesSubTab ref="ratesSubTab" v-if="activeSubtab === 'rates'" />
                    <FilterSubTab
                        ref="filterSubTab"
                        v-if="activeSubtab === 'filter'"
                        :expert-mode="expertModeEnabled"
                    />
                    <PsasSubTab v-if="activeSubtab === 'psas'" />
                </form>
            </div>

            <!-- Save/Revert Buttons -->
            <div class="content_toolbar toolbar_fixed_bottom">
                <UButton
                    :label="$t('refresh')"
                    :disabled="(!hasChanges && !reloadFailed) || isSaving || isLoading"
                    @click="refresh"
                    variant="soft"
                />
                <UButton
                    :label="$t('save')"
                    :disabled="!hasChanges || isLoading || copyInFlight || reloadFailed"
                    :loading="isSaving"
                    @click="save"
                />
            </div>
        </div>
    </BaseTab>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from "vue";
import { useIsMounted } from "@/composables/useIsMounted";
import { usePidTuningStore } from "@/stores/pidTuning";
import BaseTab from "./BaseTab.vue";
import WikiButton from "@/components/elements/WikiButton.vue";
import PidSubTab from "./pid-tuning/PidSubTab.vue";
import RatesSubTab from "./pid-tuning/RatesSubTab.vue";
import FilterSubTab from "./pid-tuning/FilterSubTab.vue";
import PsasSubTab from "./pid-tuning/PsasSubTab.vue";
import SettingRow from "../elements/SettingRow.vue";
import SubtabNav from "@/components/elements/SubtabNav.vue";
import { useFlightControllerStore } from "@/stores/fc";
import { i18n } from "@/js/localization";
import { validateTuningSliders } from "@/composables/useTuningSliders";
import semver from "semver";
import { API_VERSION_1_45, API_VERSION_1_47, API_VERSION_1_50 } from "@/js/data_storage";
import { isExpertModeEnabled } from "@/js/utils/isExpertModeEnabled";
import { useNavigationStore } from "@/stores/navigation";
import { useDialog } from "@/composables/useDialog";
import { useTranslation } from "i18next-vue";
import { gui_log } from "@/js/gui_log";
import { useSaving } from "@/composables/useSaving";
import { useReboot } from "@/composables/useReboot";
import { runTabLoad } from "@/composables/useTabLoad";
import { registerTabSave, registerUnsavedChangesForComponent } from "@/js/unsaved_changes";
import { CopyProfileType, usePidTuningMsp } from "@/composables/pidTuning/usePidTuningMsp";

/** What CopyProfileDialog confirms with: the selected target profile and/or rate, psas profile. */
interface CopyProfileSelection {
    profile: number | null;
    rateProfile: number | null;
    psasProfile: number | null;
}

const { t } = useTranslation();
const pidTuningStore = usePidTuningStore();
const navigationStore = useNavigationStore();
const fcStore = useFlightControllerStore();
const dialog = useDialog();
const {
    loadPidTuningData,
    writePidTuningConfig,
    selectPidProfile,
    selectRateProfile,
    copyProfile: sendCopyProfile,
    resetPidProfile,
    selectPsasProfile,
    resetPsasProfile: sendResetPsasProfile,
} = usePidTuningMsp();

// State - use navigation store for expert mode
const expertModeEnabled = computed(() => navigationStore.expertMode);
const activeSubtab = ref("pid");
const showAllPids = ref(false);
const currentProfile = ref(fcStore.config.profile);
const currentRateProfile = ref(0);
const currentPsasProfile = ref(0);
const isMounted = useIsMounted();
// Guards for the TX-driven profile sync (see watchers below).
const isLoading = computed(() => loadDepth.value > 0);
let syncingFromFc = false;
// A profile change received from the FC while edits were pending. syncProfileFromFc() can't
// adopt it without clobbering the user's edits, so remember it and reconcile once hasEdits
// goes false. Without this, the FC switches A→B under edits, the user restores the values,
// hasEdits turns false, but the watcher does not re-fire (fcStore.config is unchanged) and
// the selector stays on A.
const pendingFcProfile = ref<{ profile?: number; rateProfile?: number; psasProfile?: number } | null>(null);
// Depth counter for in-flight profile-select + reload sequences. Each selection holds one
// unit from before its MSP_SELECT_SETTING until its reload finishes, so a second selection
// cannot have its busy state cleared by the first load's finally block.
const loadDepth = ref(0);
// Set when a profile reload fails after the selectors were already switched. While true, the
// form and selectors must not be trusted: the displayed profile and the loaded values may not
// match. Save and the selectors stay disabled until a successful load clears it.
const reloadFailed = ref(false);
// True while a copy (MSP_COPY_PROFILE) is in flight. save() refuses to start while it is set,
// so a completed RAM-only copy cannot be followed by markProfileClean() from an overlapping Save.
const copyInFlight = ref(false);
const pidSubTab = ref<InstanceType<typeof PidSubTab> | null>(null);
const filterSubTab = ref<InstanceType<typeof FilterSubTab> | null>(null);
const ratesSubTab = ref(null);

const hasPSAS = () => {
    const fcStore = useFlightControllerStore();
    return semver.gte(fcStore.config.apiVersion, API_VERSION_1_50) && fcStore.config.buildOptions.includes("USE_PSAS");
};

// Profile count — matches original loadProfilesList() logic
const numberOfProfiles = computed(() => fcStore.config.numProfiles ?? 3);

// Rate profile count — matches original loadRateProfilesList() logic
const numberOfRateProfiles = computed(() => {
    if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_47)) {
        return fcStore.config.numberOfRateProfiles ?? 4;
    }
    return 4;
});

// PSAS profile count — matches original loadPsasProfilesList() logic
const numberOfPsasProfiles = computed(() => {
    if (hasPSAS()) {
        return fcStore.config.numberOfPsasProfiles ?? 4;
    }
    return 0;
});

// Items arrays for USelect / UTabs
const profileItems = computed(() => {
    const items = [];
    for (let i = 0; i < numberOfProfiles.value; i++) {
        items.push({ label: i18n.getMessage("pidTuningProfileOption", [i + 1]), value: i });
    }
    return items;
});

const rateProfileItems = computed(() => {
    const items = [];
    for (let i = 0; i < numberOfRateProfiles.value; i++) {
        items.push({ label: i18n.getMessage("pidTuningRateProfileOption", [i + 1]), value: i });
    }
    return items;
});

const psasProfileItems = computed(() => {
    const items = [];
    for (let i = 0; i < numberOfPsasProfiles.value; i++) {
        items.push({ label: i18n.getMessage("pidTuningPsasProfileOption", [i + 1]), value: i });
    }
    return items;
});

const subtabItems = computed(() => {
    const items = [
        { label: t("pidTuningSubTabPid"), value: "pid", icon: "i-lucide-sliders-horizontal" },
        { label: t("pidTuningSubTabRates"), value: "rates", icon: "i-lucide-gauge" },
        { label: t("pidTuningSubTabFilter"), value: "filter", icon: "i-lucide-filter" },
    ];

    if (hasPSAS()) {
        items.push({ label: t("pidTuningSubTabPsas"), value: "psas", icon: "i-lucide-sliders-horizontal" });
    }

    return items;
});

// Profile name state lifted from child components
const pidProfileName = ref("");
const rateProfileName = ref("");
const psasProfileName = ref("");

const showProfileName = computed(
    () => semver.gte(fcStore.config.apiVersion, API_VERSION_1_45) && ["pid", "filter"].includes(activeSubtab.value),
);
const showRateProfileName = computed(
    () => semver.gte(fcStore.config.apiVersion, API_VERSION_1_45) && activeSubtab.value === "rates",
);

const showPsasProfileName = computed(() => activeSubtab.value === "psas");
const localProfileName = computed({
    get: () => pidProfileName.value,
    set: (val) => {
        pidProfileName.value = val;
    },
});

const localRateProfileName = computed({
    get: () => rateProfileName.value,
    set: (val) => {
        rateProfileName.value = val;
    },
});

const localPsasProfileName = computed({
    get: () => psasProfileName.value,
    set: (val) => {
        psasProfileName.value = val;
    },
});

// hasChanges is owned by the Pinia store
const hasChanges = computed(() => pidTuningStore.hasChanges);
registerUnsavedChangesForComponent(() => hasChanges.value);
// Value edits only: a pending profile switch is unsaved work, but it must not lock the profile
// selectors — otherwise a switch could only be undone by saving it first.
const hasEdits = computed(() => pidTuningStore.hasEdits);

async function loadConfig() {
    if (!isMounted.value) {
        return false;
    }

    // Pin the profiles the upcoming read belongs to. initializeUI() below may adopt a
    // different active profile if the FC switched mid-read; the reconciliation must
    // compare against this pinned identity, not against the freshly overwritten selector.
    const readProfile = fcStore.config.profile;
    const readRateProfile = fcStore.config.rateProfile;
    const readPsasProfile = fcStore.config.psasProfile;

    // Load all PID tuning related MSP data
    await loadPidTuningData();

    // Align the selectors with the indices the names are read under BEFORE assigning
    // the names. The name watchers mirror the lifted refs into fcStore.config indexed
    // by current*Profile; if the selector still held a stale value (e.g. 0 from the
    // initial ref while the FC is on B), the watcher would cache B's name under 0.
    // read* stay the pinned reconciliation identity and are not used for this.
    currentProfile.value = readProfile;
    currentRateProfile.value = readRateProfile;
    currentPsasProfile.value = readPsasProfile;

    // Initialize profile names from fcStore.config
    if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_45)) {
        pidProfileName.value = fcStore.config.pidProfileNames?.[readProfile] || "";
        rateProfileName.value = fcStore.config.rateProfileNames?.[readRateProfile] || "";
    }

    if (hasPSAS()) {
        psasProfileName.value = fcStore.config.psasProfileNames?.[readPsasProfile] || "";
    }

    if (!isMounted.value) {
        return;
    }

    // Initialize UI state
    initializeUI();

    // Validate slider positions against FC state (determines whether
    // sliders are valid and should be enabled).  Must happen before
    // snapshot so slider-validated values are captured as originals.
    await validateTuningSliders();

    // Force sub-tabs to sync their local slider refs from FC state
    if (pidSubTab.value?.forceUpdateSliders) {
        pidSubTab.value.forceUpdateSliders();
    }
    if (filterSubTab.value?.forceUpdateSliders) {
        filterSubTab.value.forceUpdateSliders();
    }

    // Declare the identity the loaded values belong to BEFORE baselining. serializeEdits
    // indexes profile names by displayedProfiles, so the baseline must already see the
    // new profile's name. Otherwise switching A→B with no value edits re-baselines on A's
    // name, then setDisplayedProfiles flips to B, and the name change alone makes
    // hasEdits true — disabling the selector until save/refresh.
    pidTuningStore.setDisplayedProfiles({
        profile: readProfile,
        rateProfile: readRateProfile,
        psasProfile: readPsasProfile,
    });

    // The loaded values are the clean baseline. The profile baseline is deliberately
    // left alone: a switch made here is unsaved until it reaches EEPROM.
    pidTuningStore.markEditsClean();

    // The FC can change the active profile while loadData() is running ...
    if (!pidTuningStore.hasEdits && !syncingFromFc) {
        const fcProfile = fcStore.config.profile;
        const fcRateProfile = fcStore.config.rateProfile;
        const fcPsasProfile = fcStore.config.psasProfile;

        // Compare against the pinned read identity, not against the selectors (which may still
        // hold the previous profile until we adopt here).
        const profileChanged =
            fcProfile !== readProfile || fcRateProfile !== readRateProfile || fcPsasProfile !== readPsasProfile;

        if (profileChanged) {
            currentProfile.value = fcProfile;
            currentRateProfile.value = fcRateProfile;
            currentPsasProfile.value = fcPsasProfile;
            pidTuningStore.setDisplayedProfiles({
                profile: fcProfile,
                rateProfile: fcRateProfile,
                psasProfile: fcPsasProfile,
            });

            await loadPidTuningData();

            // Re-init names for the active profiles. Read by the snapshot taken above
            // (fc*), so the name matches the selector that the watchers will mirror to.
            if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_45)) {
                pidProfileName.value = fcStore.config.pidProfileNames?.[fcProfile] || "";
                rateProfileName.value = fcStore.config.rateProfileNames?.[fcRateProfile] || "";
            }
            if (hasPSAS()) {
                psasProfileName.value = fcStore.config.psasProfileNames?.[fcPsasProfile] || "";
            }

            // Re-baseline against the freshly loaded values.
            await validateTuningSliders();
            if (pidSubTab.value?.forceUpdateSliders) {
                pidSubTab.value.forceUpdateSliders();
            }
            if (filterSubTab.value?.forceUpdateSliders) {
                filterSubTab.value.forceUpdateSliders();
            }
            pidTuningStore.markEditsClean();
        } else {
            // No mid-load switch: adopt the pinned read identity as the displayed one.
            currentProfile.value = readProfile;
            currentRateProfile.value = readRateProfile;
            currentPsasProfile.value = readPsasProfile;
        }
    } else {
        // Edits or a sync in flight: adopt the pinned read identity as what is displayed.
        currentProfile.value = readProfile;
        currentRateProfile.value = readRateProfile;
        currentPsasProfile.value = readPsasProfile;
    }
    reloadFailed.value = false;
    return true;
}

// MSP Data Loading
async function loadData() {
    loadDepth.value++;
    try {
        return await runTabLoad(loadConfig, (e) => {
            console.error("[PidTuning] Failed to load data:", e);
        });
    } finally {
        loadDepth.value--;
    }
}

function initializeUI() {
    // Do NOT overwrite the selectors here: the reconciliation below compares the profiles the
    // data was read for (pinned in loadData) against the FC's active profile. Adopting the
    // active profile now would make that comparison see B on both sides and skip the reload.
    // setDisplayedProfiles is called by the caller with the pinned identity instead.
    navigationStore.expertMode = isExpertModeEnabled();
}

// Profile Management
async function onProfileChange() {
    pendingFcProfile.value = null;
    const previous = fcStore.config.profile;
    loadDepth.value++;
    try {
        fcStore.config.profile = currentProfile.value;
        await selectPidProfile(currentProfile.value);
        await loadData();
    } catch (error) {
        // Restore the selection the FC is still on, so the selector matches reality.
        currentProfile.value = previous;
        fcStore.config.profile = previous;
        console.error("[PidTuningTab] Failed to select PID profile:", error);
    } finally {
        loadDepth.value--;
    }
}

async function onRateProfileChange() {
    pendingFcProfile.value = null;
    const previous = fcStore.config.rateProfile;
    loadDepth.value++;
    try {
        fcStore.config.rateProfile = currentRateProfile.value;
        await selectRateProfile(currentRateProfile.value);
        await loadData();
    } catch (error) {
        // Restore the selection the FC is still on, so the selector matches reality.
        currentRateProfile.value = previous;
        fcStore.config.rateProfile = previous;
        console.error("[PidTuningTab] Failed to select rate profile:", error);
    } finally {
        loadDepth.value--;
    }
}

async function onPsasProfileChange() {
    pendingFcProfile.value = null;
    const previous = fcStore.config.psasProfile;
    loadDepth.value++;
    try {
        fcStore.config.psasProfile = currentPsasProfile.value;
        await selectPsasProfile(currentPsasProfile.value);
        // A failed reload leaves the store holding the previous profile's PSAS values while the
        // selector and fcStore.config already point at the new one. writePidTuningConfig()'s
        // index check compares against fcStore.config.psasProfile, which we just set, so it
        // cannot catch this. Block Save until a successful reload confirms the new profile's
        // values; Refresh stays available to retry.
        if (!(await loadData())) {
            reloadFailed.value = true;
        }
    } catch (error) {
        // Restore the selection the FC is still on, so the selector matches reality.
        currentPsasProfile.value = previous;
        fcStore.config.psasProfile = previous;
        console.error("[PidTuningTab] Failed to select PSAS profile:", error);
    } finally {
        loadDepth.value--;
    }
}

async function copyProfile() {
    // Create options for profiles excluding current one
    const options = [];
    for (let i = 0; i < numberOfProfiles.value; i++) {
        if (i !== currentProfile.value) {
            const name = i18n.getMessage("pidTuningProfileOption", [i + 1]);
            options.push({ value: i, label: name });
        }
    }

    if (options.length === 0) {
        console.warn("[PidTuningTab] No other profiles available to copy to");
        return;
    }

    // Show copy profile dialog (Vue component with profile + rate selects)
    dialog.openCopyProfile(
        t("dialogCopyProfileTitle"),
        t("dialogCopyProfileNote"),
        options,
        [],
        async (selected: CopyProfileSelection | null) => {
            // selected: { profile, rateProfile }
            if (selected && typeof selected.profile === "number") {
                const targetProfile = selected.profile;

                // Do not start a copy while Save/Load is in flight: a completed copy sets
                // profileUnsaved, which save() could clear with markProfileClean().
                if (isSaving.value || isLoading.value || reloadFailed.value || copyInFlight.value) {
                    gui_log(t("pidTuningCopyRefused"));
                    return;
                }

                copyInFlight.value = true;
                try {
                    await sendCopyProfile(CopyProfileType.PID, currentProfile.value, targetProfile);
                    // The copy landed in the destination profile in RAM only, and nothing on screen
                    // reflects it — flag it so Save is the way out.
                    pidTuningStore.markProfileUnsaved();
                    console.log(`[PidTuningTab] Copied profile ${currentProfile.value} to ${targetProfile}`);
                } catch (error) {
                    console.error("[PidTuningTab] Failed to copy profile:", error);
                } finally {
                    copyInFlight.value = false;
                }
            }
        },
        () => {
            // cancelled
        },
    );
}

function copyPsasProfile() {
    // Create options for profiles excluding current one
    const options = [];
    for (let i = 0; i < numberOfPsasProfiles.value; i++) {
        if (i !== currentPsasProfile.value) {
            const name = i18n.getMessage("pidTuningPsasProfileOption", [i + 1]);
            options.push({ value: i, label: name });
        }
    }

    if (options.length === 0) {
        console.warn("[PsasTuningTab] No other profiles available to copy to");
        return;
    }

    const sourceProfile = currentPsasProfile.value;

    // Show copy profile dialog (Vue component with profile + rate selects)
    dialog.openCopyProfile(
        t("dialogCopyProfileTitle"),
        t("dialogCopyProfileNote"),
        options,
        [],
        async (selected: CopyProfileSelection | null) => {
            // selected: { profile, psasProfile }
            if (selected && typeof selected.profile === "number") {
                const targetProfile = selected.profile;

                // Do not start a copy while Save/Load is in flight: a completed copy sets
                // profileUnsaved, which save() could clear with markProfileClean().
                if (isSaving.value || isLoading.value || reloadFailed.value || copyInFlight.value) {
                    gui_log(t("pidTuningCopyRefused"));
                    return;
                }

                if (targetProfile === fcStore.config.psasProfile) {
                    gui_log(t("pidTuningCopyTargetActive"));
                    return;
                }

                copyInFlight.value = true;
                try {
                    await sendCopyProfile(CopyProfileType.PSAS, sourceProfile, targetProfile);
                    // The copy landed in the destination profile in RAM only, and nothing on screen
                    // reflects it — flag it so Save is the way out.
                    pidTuningStore.markProfileUnsaved();
                    console.log(`[PsasTuningTab] Copied profile ${sourceProfile} to ${targetProfile}`);
                } catch (error) {
                    console.error("[PsasTuningTab] Failed to copy profile:", error);
                } finally {
                    copyInFlight.value = false;
                }
            }
        },
        () => {
            // cancelled
        },
    );
}

async function copyRateProfile() {
    // Create options for rate profiles excluding current one
    const options = [];
    for (let i = 0; i < numberOfRateProfiles.value; i++) {
        if (i !== currentRateProfile.value) {
            const name = i18n.getMessage("pidTuningRateProfileOption", [i + 1]);
            options.push({ value: i, label: name });
        }
    }

    if (options.length === 0) {
        console.warn("[PidTuningTab] No other rate profiles available to copy to");
        return;
    }

    // Show copy rate profile dialog (use same Vue dialog but only rate options)
    dialog.openCopyProfile(
        t("dialogCopyProfileTitle"),
        t("dialogCopyProfileNote"),
        [],
        options,
        async (selected: CopyProfileSelection | null) => {
            if (selected && typeof selected.rateProfile === "number") {
                const targetProfile = selected.rateProfile;

                if (isSaving.value || isLoading.value || reloadFailed.value || copyInFlight.value) {
                    gui_log(t("pidTuningCopyRefused"));
                    return;
                }

                copyInFlight.value = true;
                try {
                    await sendCopyProfile(CopyProfileType.RATE, currentRateProfile.value, targetProfile);
                    pidTuningStore.markProfileUnsaved();
                    console.log(`[PidTuningTab] Copied rate profile ${currentRateProfile.value} to ${targetProfile}`);
                } catch (error) {
                    console.error("[PidTuningTab] Failed to copy rate profile:", error);
                } finally {
                    copyInFlight.value = false;
                }
            }
        },
        () => {
            // cancelled
        },
    );
}

async function resetProfile() {
    if (hasEdits.value || isSaving.value || isLoading.value) {
        return;
    }
    loadDepth.value++;
    try {
        await resetPidProfile();
        // The reset rewrote the profile in RAM only, and the reload below adopts those defaults as
        // the clean value baseline — so flag the reset itself as work that still needs an EEPROM
        // write, or it would read as saved the moment the reload lands.
        pidTuningStore.markProfileUnsaved();
        await loadData();
        gui_log(t("pidTuningPidProfileReset"));
    } catch (error) {
        console.error("[PidTuningTab] Failed to reset profile:", error);
    } finally {
        loadDepth.value--;
    }
}

async function resetPsasProfile() {
    if (pidTuningStore.hasEdits || isSaving.value || isLoading.value) {
        return;
    }
    loadDepth.value++;
    try {
        await sendResetPsasProfile();
        pidTuningStore.markProfileUnsaved();
        await loadData();
        gui_log(t("pidTuningPsasProfileReset"));
    } catch (error) {
        console.error("[PsasTuningTab] Failed to reset profile:", error);
    } finally {
        loadDepth.value--;
    }
}

function toggleShowAllPids() {
    showAllPids.value = !showAllPids.value;
}

// Save/Refresh
const { isSaving, runSave } = useSaving();
const { saveToEeprom } = useReboot();

function save() {
    if (!hasChanges.value || isLoading.value || copyInFlight.value || reloadFailed.value) {
        return;
    }

    return runSave(async () => {
        // Normalize profile names before saving
        pidProfileName.value = pidProfileName.value.trim();
        rateProfileName.value = rateProfileName.value.trim();

        // Save profile names to fcStore.config (API 1.45+)
        if (fcStore.config.pidProfileNames) {
            // Key by the displayed profile; writePidTuningConfig() refuses if it diverged.
            fcStore.config.pidProfileNames[currentProfile.value] = pidProfileName.value;
        }
        if (fcStore.config.rateProfileNames) {
            fcStore.config.rateProfileNames[currentRateProfile.value] = rateProfileName.value;
        }

        // Pin what this save is about to write. The sub-tabs are inert while it runs, but the
        // profile name inputs in the header stay live and were copied above, so an edit made to
        // them in that window is not covered — baselining on the post-save state would swallow it.

        if (hasPSAS()) {
            psasProfileName.value = psasProfileName.value.trim();
            if (fcStore.config.psasProfileNames) {
                // Key by the displayed profile, matching what the form shows. If the FC switched
                // profiles under us, writePidTuningConfig() will refuse before the name is sent.
                fcStore.config.psasProfileNames[currentPsasProfile.value] = psasProfileName.value;
            }
        }

        const pending = pidTuningStore.takeEditsSnapshot();

        // Save PIDs, advanced tuning, rates, filters, sliders, profile names and wing config.
        // The displayed PSAS profile is passed so the MSP layer can refuse a mismatched write.
        await writePidTuningConfig({
            profile: currentProfile.value,
            rateProfile: currentRateProfile.value,
            psasProfile: currentPsasProfile.value,
        });

        // Persist to EEPROM (no reboot)
        await saveToEeprom();

        // Only after a successful persist: re-validate sliders, refresh the slider
        // displays and update the dirty baseline.
        await validateTuningSliders();

        // Force Vue components to update slider displays
        if (pidSubTab.value?.forceUpdateSliders) {
            pidSubTab.value.forceUpdateSliders();
        }
        if (filterSubTab.value?.forceUpdateSliders) {
            filterSubTab.value.forceUpdateSliders();
        }

        // Update the baselines against what was actually written. The EEPROM write persisted
        // the active profile selection, and any reset or copy, along with it.
        pidTuningStore.markEditsClean(pending);
        pidTuningStore.markProfileClean();
    });
}
registerTabSave(() => save());

async function refresh() {
    try {
        if (await loadData()) {
            gui_log(t("pidTuningDataRefreshed"));
        }
    } catch (error) {
        console.error("[PidTuningTab] Failed to refresh data:", error);
    }
}

// Mirror the lifted profile-name inputs into fcStore.config — that is what the save crunches, and
// what the store compares against its baseline.
watch(
    () => pidProfileName.value,
    (newValue) => {
        if (fcStore.config.pidProfileNames) {
            fcStore.config.pidProfileNames[currentProfile.value] = newValue;
        }
    },
);

watch(
    () => rateProfileName.value,
    (newValue) => {
        if (fcStore.config.rateProfileNames) {
            fcStore.config.rateProfileNames[currentRateProfile.value] = newValue;
        }
    },
);

watch(
    () => psasProfileName.value,
    (newValue) => {
        if (fcStore.config.psasProfileNames) {
            // Mirror under the displayed profile, matching save() and the form. The MSP
            // layer refuses the save if the FC's live profile diverged meanwhile.
            fcStore.config.psasProfileNames[currentPsasProfile.value] = newValue;
        }
    },
);

// Keep the profile / rate-profile selectors in sync with TX-driven changes.
// The global live-status poller (serial_backend.js) refreshes fcStore.config.profile and
// fcStore.config.rateProfile via MSP_STATUS_EX every 250ms; an adjustment switch on the TX
// can therefore change the active profile out from under the UI. Reflect that here and
// reload — but never clobber unsaved edits or interrupt an in-flight load. Restores the
// checkUpdateProfile() behaviour lost in the Vue migration (issue #5230).
async function syncProfileFromFc(kind: "profile" | "rate" | "psas") {
    if (!isMounted.value) {
        return;
    }

    // A sync or load is already in flight. The FC's change must not be dropped: remember it and
    // let the in-flight sync reconcile it once it completes, or the selector would stay on the
    // profile the load pinned while the FC has already moved on.
    if (isLoading.value || syncingFromFc || pidTuningStore.hasEdits) {
        pendingFcProfile.value ??= {};
        if (kind === "profile") {
            pendingFcProfile.value.profile = fcStore.config.profile;
        } else if (kind === "rate") {
            pendingFcProfile.value.rateProfile = fcStore.config.rateProfile;
        } else {
            pendingFcProfile.value.psasProfile = fcStore.config.psasProfile;
        }
        return;
    }

    syncingFromFc = true;
    const prevProfile = currentProfile.value;
    const prevRateProfile = currentRateProfile.value;
    const prevPsasProfile = currentPsasProfile.value;
    const prev = {
        profile: prevProfile,
        rateProfile: prevRateProfile,
        psasProfile: prevPsasProfile,
    };
    // Capture EVERY diverged axis, not just `kind`. Otherwise a simultaneous PID + rate
    // profile change cleans only one baseline, leaving the other stale (Save stays enabled).
    const diverged = captureDivergedAxes();
    try {
        currentProfile.value = fcStore.config.profile;
        currentRateProfile.value = fcStore.config.rateProfile;
        currentPsasProfile.value = fcStore.config.psasProfile;
        if (await loadData()) {
            reloadFailed.value = false;
            // Reconcile the captured mask with what the FC settled on after the load: an axis that
            // returned to the pre-sync selection must keep its baseline. Unchanged axes stay dirty —
            // e.g. an unrelated unsaved profile selection.
            pidTuningStore.markProfileSelectionClean(reconciledCleanMask(diverged, prev));
            pendingFcProfile.value = null;
            let text, value;
            switch (kind) {
                case "rate":
                    text = "pidTuningReceivedRateProfile";
                    value = fcStore.config.rateProfile;
                    break;
                case "psas":
                    text = "pidTuningReceivedPsasProfile";
                    value = fcStore.config.psasProfile;
                    break;
                default:
                    text = "pidTuningReceivedProfile";
                    value = fcStore.config.profile;
            }
            gui_log(i18n.getMessage(text, [value + 1]));
        } else {
            currentProfile.value = prevProfile;
            currentRateProfile.value = prevRateProfile;
            currentPsasProfile.value = prevPsasProfile;
            const restored = await loadData();
            reloadFailed.value = !restored;
            if (restored) {
                // Same reconciled cleanup by the captured axes, not by `kind`.
                pidTuningStore.markProfileSelectionClean(reconciledCleanMask(diverged, prev));
                pendingFcProfile.value = null;
                let text, value;
                switch (kind) {
                    case "rate":
                        text = "pidTuningReceivedRateProfile";
                        value = fcStore.config.rateProfile;
                        break;
                    case "psas":
                        text = "pidTuningReceivedPsasProfile";
                        value = fcStore.config.psasProfile;
                        break;
                    default:
                        text = "pidTuningReceivedProfile";
                        value = fcStore.config.profile;
                }
                gui_log(i18n.getMessage(text, [value + 1]));
            } else {
                gui_log(t("pidTuningReloadFailed"));
            }
        }
    } finally {
        syncingFromFc = false;
    }

    // Reconcile any FC change that arrived while this sync (or the load it ran) was busy. The
    // in-flight load pinned the old selector identity and skipped reconciliation because
    // syncingFromFc was true, so without this the selector would keep showing the pinned
    // profile while the FC has already moved on.
    await reconcilePendingFcProfile();
}

/**
 * Returns the axes where the FC's live value differs from what the selector displays.
 * Captured BEFORE the selectors are replaced in syncProfileFromFc(), so it records
 * every real change, not just the kind that triggered the synchronization.
 */
function captureDivergedAxes(): {
    profile: boolean;
    rateProfile: boolean;
    psasProfile: boolean;
} {
    return {
        profile: fcStore.config.profile !== currentProfile.value,
        rateProfile: fcStore.config.rateProfile !== currentRateProfile.value,
        psasProfile: fcStore.config.psasProfile !== currentPsasProfile.value,
    };
}

/**
 * Reconcile the pre-load divergence mask with what the FC actually settled on by the time
 * loadData() finished. An axis that returned to the selection displayed before the sync must
 * keep its previous baseline: cleaning it would record the live value (the saved one) as clean
 * and silently drop an unsaved selection the user made before the FC moved. Axes that stayed
 * on a new value are stable simultaneous changes and are safe to clean.
 */
function reconciledCleanMask(
    diverged: { profile: boolean; rateProfile: boolean; psasProfile: boolean },
    prev: { profile: number; rateProfile: number; psasProfile: number },
): { profile: boolean; rateProfile: boolean; psasProfile: boolean } {
    return {
        profile: diverged.profile && fcStore.config.profile !== prev.profile,
        rateProfile: diverged.rateProfile && fcStore.config.rateProfile !== prev.rateProfile,
        psasProfile: diverged.psasProfile && fcStore.config.psasProfile !== prev.psasProfile,
    };
}

watch(
    () => fcStore.config.profile,
    async (newValue) => {
        if (newValue !== currentProfile.value) {
            await syncProfileFromFc("profile");
        }
    },
);

watch(
    () => fcStore.config.rateProfile,
    async (newValue) => {
        if (newValue !== currentRateProfile.value) {
            await syncProfileFromFc("rate");
        }
    },
);

watch(
    () => fcStore.config.psasProfile,
    async (newValue) => {
        if (newValue !== currentPsasProfile.value) {
            await syncProfileFromFc("psas");
        }
    },
);

/**
 * Reconcile FC profile changes accumulated while a sync or load was busy (or while edits were
 * pending). Uses the same live-vs-displayed comparison as the deferred watcher: if the FC is back
 * on the displayed selection there is nothing to adopt, otherwise pick the diverged axis and
 * re-enter syncProfileFromFc(). Guarded against re-entry so the in-flight sync finishes first.
 */
async function reconcilePendingFcProfile() {
    if (isLoading.value || syncingFromFc || pidTuningStore.hasEdits || !pendingFcProfile.value) {
        return;
    }

    const liveMatchesDisplayed =
        fcStore.config.profile === currentProfile.value &&
        fcStore.config.rateProfile === currentRateProfile.value &&
        fcStore.config.psasProfile === currentPsasProfile.value;

    if (liveMatchesDisplayed) {
        pendingFcProfile.value = null;
        return;
    }

    pendingFcProfile.value = null;
    // `kind` only drives the log message; baseline cleanup uses captureDivergedAxes().
    let kind: "profile" | "rate" | "psas" = "profile";
    if (fcStore.config.rateProfile !== currentRateProfile.value) {
        kind = "rate";
    } else if (fcStore.config.psasProfile !== currentPsasProfile.value) {
        kind = "psas";
    }
    await syncProfileFromFc(kind);
}

// Once the user has no more value edits, adopt any FC profile change that arrived while edits
// were pending. This is the reconciliation the skipped syncProfileFromFc() call deferred.
watch(
    () => pidTuningStore.hasEdits,
    async (hasEditsNow) => {
        if (hasEditsNow) {
            return;
        }
        await reconcilePendingFcProfile();
    },
);

// Cleanup callback - called from gui.js tab_switch_cleanup when switching away from this tab
function cleanup(callback?: () => void) {
    // Any cleanup needed before unmounting
    // Call the callback to signal cleanup is complete
    if (callback) {
        callback();
    }
}

function selectSubtab(subtab: string) {
    if (subtabItems.value.some((item) => item.value === subtab)) {
        activeSubtab.value = subtab;
    }
}

defineExpose({ cleanup, selectSubtab });

// Lifecycle
onMounted(async () => {
    // Baseline the profile selection on the profile the FC is running when the tab opens, so only
    // a switch made from here counts as unsaved. A failed load leaves it untracked.
    if (await loadData()) {
        pidTuningStore.markProfileClean();
    }
});
</script>

<style>
/* ====================================================================
   PID Tuning Tab — global (unscoped) styles
   Scoped under .tab-pid_tuning to avoid leaking into other tabs.
   Migrated from src/css/tabs/pid_tuning.less
   ==================================================================== */

/* ── Table base ───────────────────────────────────────────────────── */
.tab-pid_tuning table {
    float: inline-start;
    margin: 0;
    border-collapse: collapse;
    width: 100%;
    table-layout: fixed;
    padding: 1px;
    border-bottom: 0 solid var(--surface-500);
}
.tab-pid_tuning .cf tr {
    background-color: var(--surface-400);
}
.tab-pid_tuning .cf th {
    border-inline-end: solid 1px var(--surface-500);
    height: 19px;
    font-weight: normal;
    padding: 4px;
    color: var(--text);
    text-align: start;
    background: var(--surface-300);
}
.tab-pid_tuning .cf th:first-child {
    border-start-start-radius: 3px;
}
.tab-pid_tuning .cf th:last-child {
    border-inline-end: 0;
    border-start-end-radius: 3px;
}
.tab-pid_tuning .cf td:first-child {
    border-end-start-radius: 3px;
}
.tab-pid_tuning .cf td:last-child {
    border-end-end-radius: 3px;
    border-inline-end: 0;
    padding-bottom: 0;
}
.tab-pid_tuning .cf input {
    margin: 4px;
    width: calc(100% - 10px);
    border: 1px solid var(--surface-500);
    border-radius: 3px;
}
.tab-pid_tuning .cf select {
    margin: 4px;
    width: calc(100% - 10px);
    border: 1px solid var(--surface-500);
}
.tab-pid_tuning .cf .throttleCurvePreview {
    padding: 0;
}
/* ── Curves & canvas ──────────────────────────────────────────────── */
.tab-pid_tuning .throttle_curve {
    float: inline-end;
    width: 100%;
    background-size: 200%;
    height: 164px;
}
.tab-pid_tuning .curves {
    float: inline-start;
    margin-inline-end: 10px;
}
.tab-pid_tuning .rate_curve {
    height: 362px;
    min-width: 200px;
}

.tab-pid_tuning table .inputBackground {
    background: white;
}
.tab-pid_tuning table td {
    border-bottom: 0 solid var(--surface-500);
    padding: 0.5rem;
    border-inline-end: 1px solid var(--surface-500);
}
.tab-pid_tuning table th {
    padding: 0;
    border: 0;
    font-weight: normal;
    text-overflow: ellipsis;
    overflow: hidden;
    color: var(--text);
}
.tab-pid_tuning table tr td:first-child {
    text-align: start;
}
.tab-pid_tuning table tr td:last-child {
    border-inline-end: 0 solid var(--surface-500);
    text-align: start;
}
.tab-pid_tuning table .groupSwitchValue {
    display: inline-flex;
}
.tab-pid_tuning table .groupSwitchValue .inputValue {
    width: 80px;
}
.tab-pid_tuning table input {
    display: block;
    width: calc(100% - 0px);
    height: 20px;
    line-height: 20px;
    border: 1px solid var(--surface-500);
    border-radius: 3px;
}

.tab-pid_tuning .note,
.tab-pid_tuning .danger {
    margin-bottom: 0;
}

/* ── Filter sub-tab ───────────────────────────────────────────────── */
.tab-pid_tuning .subtab-filter table select {
    display: inline-block;
}
.tab-pid_tuning .subtab-filter .newFilter .helpicon {
    margin-top: 2px;
}
.tab-pid_tuning .subtab-filter .sliderLabels tr td:first-child {
    width: 10%;
}

/* ── Slider divider ───────────────────────────────────────────────── */
.tab-pid_tuning .sliderDivider {
    padding: 3px;
    border-top: 1px solid var(--surface-500);
    border-bottom: 1px solid var(--surface-500);
}

/* ── PID titlebar ─────────────────────────────────────────────────── */
.tab-pid_tuning .pid_titlebar {
    color: white;
    background-color: var(--surface-300);
    border-start-start-radius: 3px;
    border-start-end-radius: 3px;
}
.tab-pid_tuning .pid_titlebar th {
    padding: 0.5rem;
    text-align: center;
    border-inline-end: 1px solid var(--surface-500);
}
.tab-pid_tuning .pid_titlebar th:first-child {
    text-align: start;
    border-start-start-radius: 3px;
}
.tab-pid_tuning .pid_titlebar th:last-child {
    border-inline-end: none;
    border-start-end-radius: 3px;
}
.tab-pid_tuning .pid_titlebar td:first-child {
    text-align: start;
}
.tab-pid_tuning .pid_titlebar .name-helpicon-flex {
    display: flex;
    flex-flow: row wrap;
    justify-content: space-around;
}
.tab-pid_tuning .pid_titlebar .name-helpicon-flex .helpicon {
    margin-inline-end: 0;
}

/* ── Optional / accel PID sections ────────────────────────────────── */
.tab-pid_tuning #pid_optional table th,
.tab-pid_tuning .pid_optional table th,
.tab-pid_tuning #pid_optional table td,
.tab-pid_tuning .pid_optional table td {
    width: 25%;
}
.tab-pid_tuning #pid_accel table th,
.tab-pid_tuning #pid_accel table td {
    width: 33%;
}

/* ── Compensation table ───────────────────────────────────────────── */
.tab-pid_tuning table.compensation tr {
    height: 30px;
    border-bottom: 1px solid var(--surface-500);
}
.tab-pid_tuning table.compensation tr:last-child {
    border-bottom: none;
}
.tab-pid_tuning table.compensation td {
    padding: 0 0.5rem;
}
.tab-pid_tuning table.compensation td:first-child:not(.filterTable) {
    width: 110px;
    text-align: center;
    vertical-align: top;
    padding-top: 4px;
}
.tab-pid_tuning table.compensation td:last-child {
    width: 100%;
}
.tab-pid_tuning table.compensation .helpicon {
    margin-inline-start: auto;
    margin-inline-end: 0;
}
.tab-pid_tuning table.compensation .suboption {
    margin-inline-start: 2%;
    display: flex;
    flex-flow: row wrap-reverse;
    align-items: center;
    padding-bottom: 2px;
}
.tab-pid_tuning table.compensation .suboption select {
    width: 80px;
    text-align-last: right;
    font-size: 1.1em;
    box-sizing: border-box;
}
.tab-pid_tuning table.compensation .suboption input {
    width: 80px;
    box-sizing: border-box;
}
.tab-pid_tuning table.compensation .suboption label {
    margin-inline-start: 5px;
}
.tab-pid_tuning table.filterTable.compensation td:first-child {
    width: 5%;
}

/* ── TPA settings ─────────────────────────────────────────────────── */
.tab-pid_tuning table.tpa-settings tr {
    height: 30px;
}

/* ── PID tuning features ──────────────────────────────────────────── */
.tab-pid_tuning .pidTuningFeatures td {
    padding: 5px;
    width: 20%;
}
.tab-pid_tuning .pidTuningFeatures td:first-child {
    width: 20%;
    padding-bottom: 6px;
    padding-top: 5px;
}
.tab-pid_tuning .pidTuningFeatures td:last-child {
    width: 80%;
}
.tab-pid_tuning .pidTuningFeatures .slider input {
    writing-mode: horizontal-tb;
}

/* ── Rates type ───────────────────────────────────────────────────── */
.tab-pid_tuning .rates_type table select {
    text-align-last: left;
}

/* ── New rates ────────────────────────────────────────────────────── */
.tab-pid_tuning .new_rates {
    text-align: center;
}
.tab-pid_tuning .new_rates td:first-child {
    border-end-start-radius: 0;
    padding-inline-start: 10px;
}
.tab-pid_tuning .new_rates td:last-child span {
    margin-inline-end: auto;
}

/* ── Misc helpers ─────────────────────────────────────────────────── */
.tab-pid_tuning .fixed_band {
    position: absolute;
    width: 100%;
    bottom: 0;
}
.tab-pid_tuning .pid_mode .helpicon {
    margin-top: 0;
}
.tab-pid_tuning .pid_titlebar.pid_titlebar_extended {
    border-radius: 0;
}
.tab-pid_tuning .helpicon {
    margin-top: 1px;
}
.tab-pid_tuning .number .helpicon {
    margin-top: 3px;
    margin-inline-end: 0;
}
.tab-pid_tuning .number {
    margin-bottom: 5px;
    clear: inline-start;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--surface-500);
    width: 100%;
    float: inline-start;
}
.tab-pid_tuning .number:last-child {
    padding-bottom: 5px;
    border-bottom: 0;
}
.tab-pid_tuning .number input {
    height: 20px;
    line-height: 20px;
    border: 1px solid var(--surface-500);
    border-radius: 3px;
    font-weight: normal;
}
.tab-pid_tuning .spacer_left {
    padding-inline-start: 0;
    float: inline-end;
    width: calc(100% - 20px);
}
.tab-pid_tuning .numberspacer {
    float: inline-start;
    width: 65px;
    height: 21px;
}
.tab-pid_tuning .right {
    float: inline-end;
}
.tab-pid_tuning .pids {
    float: inline-start;
    width: 25%;
}
.tab-pid_tuning .roll {
    border-end-start-radius: 3px;
}
.tab-pid_tuning .pidTuningLevel {
    float: inline-start;
}
.tab-pid_tuning .borderleft {
    border-start-start-radius: 3px;
    border-start-end-radius: 3px;
}
.tab-pid_tuning .textleft {
    width: 25%;
    float: inline-start;
    text-align: start;
}
.tab-pid_tuning .topspacer {
    margin-top: 5px;
}

/* ── Bracket icon ─────────────────────────────────────────────────── */
.tab-pid_tuning .bracket {
    background-image: url(../../images/icons/icon_bracket.svg);
    background-repeat: no-repeat;
    height: 35px;
    width: 14px;
    margin-top: -23px;
    margin-inline-start: 8px;
}

/* ── Rates preview ────────────────────────────────────────────────── */
.tab-pid_tuning .rates_preview_cell {
    position: relative;
    width: 100%;
    height: 362px;
}
.tab-pid_tuning .rates_preview {
    position: absolute;
    top: 0;
    inset-inline-start: 0;
    inset-inline-end: 0;
    bottom: 0;
    background-size: 100%;
}

/* ── PID tuning table ─────────────────────────────────────────────── */
.tab-pid_tuning .pidTuning td {
    padding: 5px;
    width: 40%;
}
.tab-pid_tuning .pidTuning td:first-child {
    width: 10%;
    padding-bottom: 6px;
    padding-top: 5px;
}
.tab-pid_tuning .pidTuning td:last-child {
    width: 40%;
}
.tab-pid_tuning .pidTuning tr {
    width: 100%;
    border-bottom: 1px solid var(--surface-500);
    padding: 0;
}

/* ── RC curve ─────────────────────────────────────────────────────── */
.tab-pid_tuning .rc_curve .cf tr td {
    padding: 0;
}
.tab-pid_tuning .rc_curve_bg {
    float: inline-start;
}
.tab-pid_tuning .new_rates_last-child {
    border-bottom: none;
}
.tab-pid_tuning .filter {
    padding-inline-start: 5px;
}

/* ── Dialog ───────────────────────────────────────────────────────── */
.tab-pid_tuning dialog {
    width: 40em;
    border-radius: 5px;
}
.tab-pid_tuning dialog .buttons {
    position: static;
    margin-top: 2em;
}
.tab-pid_tuning dialog h3 {
    margin-bottom: 0.5em;
}
.tab-pid_tuning dialog select {
    border: 1px solid var(--surface-500);
    margin-inline-start: 5px;
    width: 120px;
}

/* ── Tuning sliders ───────────────────────────────────────────────── */
.tab-pid_tuning .tuningSlider {
    -webkit-appearance: none;
    width: 100%;
    height: 1rem;
    border: none !important;
    outline: none !important;
    opacity: 0.8;
    transition: opacity 0.2s;
    background: var(--surface-200);
    background-color: transparent !important;
    padding: 0.25rem !important;
}
.tab-pid_tuning .tuningSlider:hover {
    opacity: 1;
}
.tab-pid_tuning .tuningSlider::-webkit-slider-runnable-track {
    -webkit-appearance: none;
    border: solid 1px var(--surface-500);
    border-radius: 4px;
    background: linear-gradient(90deg, var(--surface-300) 0%, var(--surface-400) 50%, var(--error-500) 100%);
    height: 15px;
}
.tab-pid_tuning .tuningSlider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 23px;
    height: 23px;
    border-radius: 50%;
    background: var(--primary-500);
    border: solid 1px var(--surface-300);
    cursor: pointer;
    position: relative;
    bottom: 5px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
}
.tab-pid_tuning .nonExpertModeSliders .tuningSlider::-webkit-slider-runnable-track {
    background: linear-gradient(90deg, var(--surface-300) 0%, var(--surface-400) 50%, var(--error-500) 100%);
    background-size: 55%;
    background-position: 44%;
    background-repeat: no-repeat;
}
.tab-pid_tuning .disabledSliders .tuningSlider::-webkit-slider-runnable-track {
    background: linear-gradient(90deg, var(--surface-300) -50%, var(--surface-400) 50%, var(--surface-300) 150%);
    background-repeat: no-repeat;
}
.tab-pid_tuning .disabledSliders .tuningSlider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 23px;
    height: 23px;
    border-radius: 50%;
    background: transparent;
    border: solid 1px var(--surface-300);
    cursor: pointer;
    position: relative;
    bottom: 5px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
}

/* ── Slider labels ────────────────────────────────────────────────── */
.tab-pid_tuning .sliderLabels tr {
    border-bottom: 1px solid var(--surface-500);
}
.tab-pid_tuning .sliderLabels tr:last-child {
    border-bottom: none;
}
.tab-pid_tuning .sliderLabels tr td:first-child {
    text-align: end;
    width: 20%;
}
.tab-pid_tuning .sliderLabels tr td:nth-child(2) {
    text-align: center;
    width: 32px;
}
.tab-pid_tuning .sliderLabels tr td:last-child {
    width: 30px;
}
.tab-pid_tuning .sliderLabels span {
    color: var(--text);
    font-size: 12px;
}

/* ── Tuning PID sliders titlebar ──────────────────────────────────── */
.tab-pid_tuning .tuningPIDSliders .pid_titlebar th {
    text-align: center;
}
.tab-pid_tuning .tuningPIDSliders .pid_titlebar th:first-child {
    width: 20%;
    text-align: start;
}
.tab-pid_tuning .tuningPIDSliders .pid_titlebar th:first-child div {
    display: inline-block;
}
.tab-pid_tuning .tuningPIDSliders .pid_titlebar th:nth-child(2) {
    width: 32px;
}
.tab-pid_tuning .tuningPIDSliders .pid_titlebar th:last-child {
    width: 30px;
}

/* ── Tuning filter sliders titlebar ───────────────────────────────── */
.tab-pid_tuning .tuningFilterSliders .pid_titlebar th {
    text-align: center;
}
.tab-pid_tuning .tuningFilterSliders .pid_titlebar th:first-child {
    width: 10%;
    border-inline-end: none;
}
.tab-pid_tuning .tuningFilterSliders .pid_titlebar th:nth-child(2) {
    width: 30px;
}
.tab-pid_tuning .tuningFilterSliders .pid_titlebar th:last-child {
    width: 30px;
}

/* ── Notes ────────────────────────────────────────────────────────── */
.tab-pid_tuning .nonExpertModeSlidersNote,
.tab-pid_tuning .expertSettingsDetectedNote {
    text-align: center;
    padding-top: 2px;
    padding-bottom: 2px;
}
.tab-pid_tuning .dynamicNotchNyquistWarningNote {
    margin: 0;
}
.tab-pid_tuning .note-button td:nth-child(n) {
    padding-inline-start: 7px;
    padding-inline-end: 7px;
    text-align: center;
}
.tab-pid_tuning .note-button td:first-child {
    width: 75%;
    border-inline-end: none;
}
.tab-pid_tuning .note-button .regular-button {
    display: block;
    overflow-wrap: break-word;
    margin: 2px;
}

/* ── Sub-tab layouts ──────────────────────────────────────────────── */
.tab-pid_tuning .subtab-rates {
    display: flex;
    flex-flow: row wrap;
    align-items: flex-start;
    justify-content: center;
    gap: 0 10px;
}
.tab-pid_tuning .subtab-rates .cf_column {
    min-width: 380px;
    flex: 1;
}
.tab-pid_tuning .subtab-pid {
    display: flex;
    flex-flow: row wrap;
    align-items: flex-start;
    justify-content: center;
    gap: 0 10px;
}
.tab-pid_tuning .subtab-pid .cf_column {
    min-width: 450px;
    flex: 1.3;
}
.tab-pid_tuning .subtab-pid .cf_column_right {
    min-width: 300px;
    margin-inline-start: 15px;
    flex: 1;
}
.tab-pid_tuning .subtab-pid .note {
    flex: 0 0 100%;
}

/* ── Filter table ─────────────────────────────────────────────────── */
.tab-pid_tuning table.filterTable {
    table-layout: auto;
}

/* ── Rates logo ───────────────────────────────────────────────────── */
.tab-pid_tuning .cf .rates_logo_bg {
    background-color: var(--surface-300);
}
.tab-pid_tuning .rates_logo_div {
    margin-top: -10%;
    text-align: center;
}
.tab-pid_tuning .rates_logo {
    width: 80%;
    height: 80%;
}
.tab-pid_tuning .float-left {
    float: inline-start;
}

/* ── Fancy header (not under .tab-pid_tuning) ─────────────────────── */
.fancy.header {
    background-color: var(--surface-400);
    padding-top: 8px;
    font-size: 12px;
    border-bottom: 1px solid var(--surface-500);
    color: var(--surface-900);
    background-image: linear-gradient(
        315deg,
        rgba(255, 255, 255, 0.2) 10%,
        transparent 10%,
        transparent 20%,
        rgba(255, 255, 255, 0.2) 20%,
        rgba(255, 255, 255, 0.2) 30%,
        transparent 30%,
        transparent 40%,
        rgba(255, 255, 255, 0.2) 40%,
        rgba(255, 255, 255, 0.2) 50%,
        transparent 50%,
        transparent 60%,
        rgba(255, 255, 255, 0.2) 60%,
        rgba(255, 255, 255, 0.2) 70%,
        transparent 70%,
        transparent 80%,
        rgba(255, 255, 255, 0.2) 80%,
        rgba(255, 255, 255, 0.2) 90%,
        transparent 90%,
        transparent 100%,
        rgba(255, 255, 255, 0.2) 100%,
        transparent
    );
}
.fancy.header th {
    padding-bottom: 4px;
    padding-top: 4px;
    padding-inline-start: 5px;
}

/* ── pid_mode (not under .tab-pid_tuning) ─────────────────────────── */
.pid_mode {
    background-color: var(--surface-400);
    margin: 0;
    text-align: start;
    padding: 0.25rem 0.5rem;
    font-size: 12px;
    border-bottom: 1px solid var(--surface-500);
    color: var(--text);
    font-weight: normal;
    display: grid;
    grid-template-columns: auto auto;
    background-image: linear-gradient(
        315deg,
        rgba(255, 255, 255, 0.2) 10%,
        transparent 10%,
        transparent 20%,
        rgba(255, 255, 255, 0.2) 20%,
        rgba(255, 255, 255, 0.2) 30%,
        transparent 30%,
        transparent 40%,
        rgba(255, 255, 255, 0.2) 40%,
        rgba(255, 255, 255, 0.2) 50%,
        transparent 50%,
        transparent 60%,
        rgba(255, 255, 255, 0.2) 60%,
        rgba(255, 255, 255, 0.2) 70%,
        transparent 70%,
        transparent 80%,
        rgba(255, 255, 255, 0.2) 80%,
        rgba(255, 255, 255, 0.2) 90%,
        transparent 90%,
        transparent 100%,
        rgba(255, 255, 255, 0.2) 100%,
        transparent
    );
}

/* ── PID row colors (not under .tab-pid_tuning) ──────────────────── */
.pid_roll {
    background-color: var(--color-axis-roll);
}
.pid_pitch {
    background-color: var(--color-axis-pitch);
}
.pid_yaw {
    background-color: var(--color-axis-yaw);
}
.pid_roll,
.pid_pitch,
.pid_yaw {
    color: black;
}

/* ── Filter two-columns ───────────────────────────────────────────── */
.subtab-filter table tr td:first-child {
    text-align: end;
    padding-inline-start: 5px;
    width: 1%;
}
.subtab-filter .two_columns {
    display: flex;
}
.subtab-filter .two_columns .two_columns_first {
    margin-inline-end: 10px;
    height: fit-content;
}
.subtab-filter .two_columns .two_columns_second {
    margin-inline-start: 10px;
    height: fit-content;
}

/* ── Tab area ─────────────────────────────────────────────────────── */
.tabarea {
    width: calc(100% - 22px);
    position: relative;
    padding: 10px;
    border: 1px solid var(--surface-500);
    border-end-end-radius: 8px;
    border-end-start-radius: 8px;
    border-top: 0 solid var(--surface-500);
    background: transparent;
}

/* ── Responsive: 575px ────────────────────────────────────────────── */
@media all and (max-width: 575px) {
    .tab-pid_tuning dialog {
        width: calc(100% - 2em);
        border-radius: unset;
    }
    .tab-pid_tuning .subtab-pid .cf_column {
        min-width: 100%;
        width: 100%;
    }
    .tab-pid_tuning .subtab-pid .cf_column_right {
        min-width: 100%;
        margin-inline-start: 0;
    }
    .tab-pid_tuning .subtab-rates .cf_column {
        min-width: 100%;
        width: 100%;
    }
    .tab-pid_tuning .note-button td:first-child {
        width: 60%;
    }
    .tab-pid_tuning .spacer_left {
        width: 100%;
    }
    .tab-pid_tuning .sliderHeaders {
        height: 18px;
        background-color: var(--surface-400);
        line-height: 13px;
        font-size: 12px;
        border-bottom: 1px solid var(--surface-500);
        color: var(--surface-900);
        font-weight: normal;
        background-image: linear-gradient(
            315deg,
            rgba(255, 255, 255, 0.2) 10%,
            transparent 10%,
            transparent 20%,
            rgba(255, 255, 255, 0.2) 20%,
            rgba(255, 255, 255, 0.2) 30%,
            transparent 30%,
            transparent 40%,
            rgba(255, 255, 255, 0.2) 40%,
            rgba(255, 255, 255, 0.2) 50%,
            transparent 50%,
            transparent 60%,
            rgba(255, 255, 255, 0.2) 60%,
            rgba(255, 255, 255, 0.2) 70%,
            transparent 70%,
            transparent 80%,
            rgba(255, 255, 255, 0.2) 80%,
            rgba(255, 255, 255, 0.2) 90%,
            transparent 90%,
            transparent 100%,
            rgba(255, 255, 255, 0.2) 100%,
            transparent
        );
    }
    .tab-pid_tuning .sliderHeaders span {
        color: var(--surface-900);
    }
    .tab-pid_tuning .sliderLabels tr.sliderHeaders td:first-child {
        text-align: start;
    }
    .tab-pid_tuning .tuningPIDSliders .pid_titlebar th:last-child,
    .tab-pid_tuning .tuningPIDSliders .pid_titlebar th:nth-child(2) {
        width: 20%;
    }
    .tab-pid_tuning .tuningFilterSliders .pid_titlebar th:last-child,
    .tab-pid_tuning .tuningFilterSliders .pid_titlebar th:nth-child(2) {
        width: 20%;
    }
    .tab-pid_tuning .pid_titlebar th div .xs {
        text-overflow: ellipsis;
        overflow: hidden;
        white-space: nowrap;
    }
    .subtab-filter .two_columns {
        flex-wrap: wrap;
    }
    .subtab-filter .two_columns .two_columns_first {
        margin-inline-end: 0;
    }
    .subtab-filter .two_columns .two_columns_second {
        margin-inline-start: 0;
    }
}

/* ── Responsive: 900px (rates column stacking) ────────────────────── */
@media all and (max-width: 900px) {
    .tab-pid_tuning .subtab-rates {
        flex-direction: column;
    }
}

/* ── Responsive: 1205px ───────────────────────────────────────────── */
@media only screen and (max-width: 1205px) {
    .tab-pid_tuning .subtab-pid .spacer_left {
        width: 100%;
    }
}

/* ── Responsive: 1405px ───────────────────────────────────────────── */
@media only screen and (max-width: 1405px) {
    .tab-pid_tuning .subtab-rates .ratePreview.spacer_left {
        width: 100%;
    }
}
</style>
