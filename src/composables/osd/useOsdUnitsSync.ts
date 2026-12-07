/*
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
 */

import { watch } from "vue";
import { useDisplayUnits, type DisplayUnitSystem } from "@/composables/useDisplayUnits";
import { useDialog } from "@/composables/useDialog";
import { useOsdStore } from "@/stores/osd";
import { useFlightControllerStore } from "@/stores/fc";
import { useConnectionStore } from "@/stores/connection";
import { useNavigationStore } from "@/stores/navigation";
import { useDialogStore } from "@/stores/dialog";
import { OSD_CONSTANTS } from "@/components/tabs/osd/osd_constants";
import { i18n } from "@/js/localization";
import { gui_log } from "@/js/gui_log";

const UNIT_LABEL_KEYS: Record<DisplayUnitSystem, string> = {
    imperial: "displayUnitsImperial",
    metric: "displayUnitsMetric",
    british: "displayUnitsBritish",
};

/** Maps the app's display units to the firmware `osd_units` value (UNIT_IMPERIAL/METRIC/BRITISH). */
export function displayUnitsToOsdUnitMode(system: DisplayUnitSystem): number {
    return OSD_CONSTANTS.UNIT_TYPES.indexOf(system.toUpperCase());
}

// Board/units pairs the user said "No, don't ask again this session" to.
const silenced = new Set<string>();

interface CheckRequest {
    force: boolean;
}

let checking = false;
// A request that arrived during a check, run once that check ends.
let queued: CheckRequest | null = null;
// Display units changed (in Options) while the OSD tab was not ready: ask on its next load, even if silenced.
let forceOnNextLoad = false;
let osdTabReady = false;

function merge(pending: CheckRequest | null, request: CheckRequest): CheckRequest {
    return { force: Boolean(pending?.force) || request.force };
}

function boardKey(system: DisplayUnitSystem): string {
    return `${useFlightControllerStore().config.uid.join(":")}/${system}`;
}

function canHaveOsd(): boolean {
    const connectionStore = useConnectionStore();
    // Not boardType: firmware reports 0 for every FC without a MAX7456, MSP DisplayPort OSDs included.
    return (
        connectionStore.connectionValid &&
        !connectionStore.virtualMode &&
        useNavigationStore().allowedTabs.includes("osd")
    );
}

/** The units only show on the OSD, so the check runs only while its tab is open with its config loaded. */
function osdTabLoaded(): boolean {
    return osdTabReady && useNavigationStore().activeTab === "osd";
}

/**
 * The OSD tab reports when its config has loaded (and when it unloads). Each load checks the
 * tab's units against the app's, working from the config the tab holds.
 */
export function setOsdTabReady(ready: boolean): void {
    osdTabReady = ready;
    if (ready) {
        void offerOsdUnitsSync();
    }
}

interface SyncAnswer {
    confirmed: boolean;
    dontAskAgain: boolean;
}

/** Ask, and close the prompt if the FC goes away first. Resolves null when it was not answered. */
async function askToSync(unitsLabel: string): Promise<SyncAnswer | null> {
    const dialogStore = useDialogStore();
    const connectionStore = useConnectionStore();
    let dismissed = false;
    let dontAskAgain = false;

    const answer = useDialog().showYesNo(
        i18n.getMessage("osdUnitsSyncTitle"),
        i18n.getMessage("osdUnitsSyncText", { units: unitsLabel }),
        {
            checkboxText: i18n.getMessage("osdUnitsSyncDontAsk"),
            onChecked: (checked) => (dontAskAgain = checked),
            onDismiss: () => (dismissed = true),
        },
    );
    const prompt = dialogStore.activeDialog;
    const stopWatching = watch(
        () => connectionStore.connectionValid,
        (valid) => {
            if (!valid && dialogStore.activeDialog === prompt) {
                dialogStore.close();
            }
        },
    );

    try {
        const confirmed = await answer;
        return dismissed ? null : { confirmed, dontAskAgain };
    } finally {
        stopWatching();
    }
}

async function checkUnits({ force }: CheckRequest): Promise<void> {
    const osdStore = useOsdStore();
    const { unitSystem } = useDisplayUnits();
    const system = unitSystem.value;
    const key = boardKey(system);
    if (!force && silenced.has(key)) {
        return;
    }

    const target = displayUnitsToOsdUnitMode(system);
    if (!osdStore.state.haveOsdFeature || osdStore.unitMode === null || osdStore.unitMode === target) {
        return;
    }

    const unitsLabel = i18n.getMessage(UNIT_LABEL_KEYS[system]);
    const answer = await askToSync(unitsLabel);
    if (answer === null) {
        // Not answered (disconnect, or another dialog took over): ask again on the next load.
        return;
    }
    if (!answer.confirmed) {
        // A plain No only skips this visit; the checkbox keeps the prompt away for the session.
        if (answer.dontAskAgain) {
            silenced.add(key);
        }
        return;
    }
    silenced.delete(key);

    // A preference changed during the prompt is handled by the check queued behind this one.
    if (!canHaveOsd() || !osdTabLoaded() || unitSystem.value !== system) {
        return;
    }

    // Pending OSD tab edits keep the units with them, for the tab's own save.
    if (osdStore.dirty) {
        osdStore.unitMode = target;
        gui_log(i18n.getMessage("osdUnitsSyncPending", { units: unitsLabel }));
        return;
    }

    await osdStore.saveUnitMode(target);
    gui_log(i18n.getMessage("osdUnitsSyncDone", { units: unitsLabel }));
}

/**
 * The OSD units live on the flight controller (`osd_units`); the Configurator only has the one
 * Display units preference. While the OSD tab is open and the two differ, offer to write the
 * app's choice to the FC. Called when the tab loads and when Options closes with new units.
 * @param force ask even if the user chose not to be asked again for these units on this board
 */
export async function offerOsdUnitsSync({ force = false } = {}): Promise<void> {
    const request = { force };
    if (!canHaveOsd()) {
        return;
    }
    if (!osdTabLoaded()) {
        // The tab checks when it loads; carry a forced request over to that check.
        forceOnNextLoad ||= force;
        return;
    }
    if (checking) {
        queued = merge(queued, request);
        return;
    }

    checking = true;
    const pendingForce = forceOnNextLoad;
    forceOnNextLoad = false;
    try {
        await checkUnits(merge(request, { force: pendingForce }));
    } catch (error) {
        console.error("Failed to sync OSD units", error);
        gui_log(i18n.getMessage("osdUnitsSyncFailed"));
    } finally {
        checking = false;
        const next = queued;
        queued = null;
        if (next) {
            void offerOsdUnitsSync(next);
        }
    }
}
