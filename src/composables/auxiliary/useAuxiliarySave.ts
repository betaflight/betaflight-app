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

import type { Ref } from "vue";
import MSP from "../../js/msp";
import { mspHelper } from "../../js/msp/MSPHelper";
import { isMspCancelled, MspCancelledError } from "../../js/msp/mspErrors";
import { AUTO_CHANNEL_INDEX, buildModeRangePayload, type Mode } from "../../js/utils/modeRanges";
import { i18n } from "../../js/localization";
import adjustBoxNameIfPeripheralWithModeID from "../../js/peripherals";
import { useFlightControllerStore } from "@/stores/fc";
import { useConnectionStore } from "@/stores/connection";
import { useSaving, withSaveFailureMessage } from "@/composables/useSaving";
import { useReboot } from "@/composables/useReboot";
import { useDialog } from "@/composables/useDialog";
import type { DirtyState } from "@/composables/useDirtyState";
import { loadAuxiliaryModeRanges } from "./useAuxiliaryData";

/**
 * Send the edited modes to the FC and persist them to EEPROM. Refused up front while any range is still on "Auto", since
 * the FC rejects a range without a channel and the save would abort part way through.
 * @param modes the tab's editable modes
 * @param requiredModeRangeCount the FC's slot count, undefined until loading succeeds
 * @param dirtyState the tab's dirty tracking; the baseline only moves after a successful persist
 */
export function useAuxiliarySave(
    modes: Mode[],
    requiredModeRangeCount: Ref<number | undefined>,
    { takeSnapshot, markClean }: Pick<DirtyState, "takeSnapshot" | "markClean">,
) {
    const fcStore = useFlightControllerStore();
    const { isSaving, runSave } = useSaving();
    const { saveToEeprom } = useReboot();
    const { openInfo } = useDialog();

    const modeName = (id: number) =>
        adjustBoxNameIfPeripheralWithModeID(
            id,
            fcStore.auxConfig[fcStore.auxConfigIds.indexOf(id)] ?? i18n.getMessage("auxiliaryUnlistedMode", { id }),
        );

    const modesWithoutChannel = () =>
        modes
            .filter((mode) =>
                mode.entries.some((entry) => entry.kind === "range" && entry.auxChannelIndex === AUTO_CHANNEL_INDEX),
            )
            .map(({ id }) => modeName(id));

    const saveModes = async () => {
        const slotCount = requiredModeRangeCount.value;
        if (slotCount === undefined) {
            return false;
        }
        const unassigned = modesWithoutChannel();
        if (unassigned.length) {
            openInfo(
                i18n.getMessage("warningTitle"),
                i18n.getMessage("auxiliaryChannelRequired", { modes: unassigned.join(", ") }),
            );
            return false;
        }

        return runSave(async () => {
            const { modeRanges, modeRangesExtra } = buildModeRangePayload(modes, slotCount, fcStore);
            // The virtual FC reports zero activation slots.
            if (!useConnectionStore().virtualMode && modeRanges.length > slotCount) {
                const message = i18n.getMessage("auxiliarySlotLimit", { count: slotCount });
                throw withSaveFailureMessage(new Error(message), message);
            }

            const links = modeRangesExtra.filter(({ linkedTo }) => linkedTo !== 0);
            const linkedModeIds = new Set(links.map(({ id }) => id));
            const chainedLink = links.find(({ linkedTo }) => linkedModeIds.has(linkedTo));
            if (chainedLink) {
                const message = i18n.getMessage("auxiliaryChainedLinks", {
                    mode: modeName(chainedLink.id),
                    target: modeName(chainedLink.linkedTo),
                });
                throw withSaveFailureMessage(new Error(message), message);
            }

            const savedSnapshot = takeSnapshot();

            const queue = MSP.callbacks;
            try {
                await mspHelper.sendModeRanges({ modeRanges, modeRangesExtra });
            } catch (error) {
                if (queue === MSP.callbacks && !isMspCancelled(error)) {
                    await loadAuxiliaryModeRanges().catch((readError: unknown) => {
                        if (!isMspCancelled(readError)) {
                            console.error("Failed to reload mode ranges", readError);
                        }
                    });
                }
                throw error;
            }

            if (queue !== MSP.callbacks) {
                throw new MspCancelledError("MSP mode range save cleared");
            }
            fcStore.$patch({ modeRanges, modeRangesExtra });
            await saveToEeprom();

            // Only after a successful persist: refresh the dirty baseline.
            markClean(savedSnapshot);
        });
    };

    return { saveModes, isSaving };
}
