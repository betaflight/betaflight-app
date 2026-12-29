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

import MSP from "../../js/msp";
import MSPCodes from "../../js/msp/MSPCodes";
import { MspCancelledError, MspError } from "../../js/msp/mspErrors";
import { useFlightControllerStore } from "@/stores/fc";
import { mspHelper } from "../../js/msp/MSPHelper";
import { useInterval } from "@/composables/useInterval";

export async function loadAuxiliaryModeRanges() {
    const fcStore = useFlightControllerStore();
    const queue = MSP.callbacks;
    const previous = { modeRanges: fcStore.modeRanges, modeRangesExtra: fcStore.modeRangesExtra };

    try {
        const ranges = await MSP.promise(MSPCodes.MSP_MODE_RANGES);
        if (queue !== MSP.callbacks) {
            throw new MspCancelledError("MSP mode range load cleared");
        }
        if (ranges && (ranges.unsupported || ranges.length % 4 !== 0)) {
            throw new MspError("Invalid MSP_MODE_RANGES reply", MSPCodes.MSP_MODE_RANGES);
        }

        const extra = await MSP.promise(MSPCodes.MSP_MODE_RANGES_EXTRA);
        if (queue !== MSP.callbacks) {
            throw new MspCancelledError("MSP mode range load cleared");
        }
        const { modeRanges, modeRangesExtra } = fcStore;
        if (
            extra &&
            (extra.unsupported ||
                extra.length !== 1 + 3 * modeRangesExtra.length ||
                modeRanges.length !== modeRangesExtra.length ||
                modeRanges.some(({ id }, index) => id !== modeRangesExtra[index].id))
        ) {
            throw new MspError("Invalid MSP_MODE_RANGES_EXTRA reply", MSPCodes.MSP_MODE_RANGES_EXTRA);
        }
    } catch (error) {
        // The first reply can update its slots before the second reply fails.
        if (queue === MSP.callbacks) {
            fcStore.$patch(previous);
        }
        throw error;
    }
}

/**
 * MSP traffic for the Modes (Auxiliary) tab: the initial load and the live RC / status polling.
 * The tab keeps only UI state and reads the results from the flightController store.
 */
export function useAuxiliaryData() {
    const { addInterval } = useInterval();

    /** Fetch everything the tab renders from; the replies land in the flightController store. */
    const loadAuxiliaryData = async () => {
        await mspHelper.loadModeCatalog();
        await loadAuxiliaryModeRanges();
        await MSP.promise(MSPCodes.MSP_RSSI_CONFIG);
        await MSP.promise(MSPCodes.MSP_RC);
        await MSP.promise(MSPCodes.MSP2_COMMON_SERIAL_CONFIG);
    };

    /**
     * Poll RC channels (50 ms) and FC status (250 ms) until the tab unmounts.
     * @param onRcData called after each MSP_RC reply, once the store holds the new channels
     */
    const startPolling = (onRcData: () => void) => {
        addInterval("aux_data_pull", () => MSP.send_message(MSPCodes.MSP_RC, false, false, onRcData), 50);
        addInterval("status_pull", () => MSP.send_message(MSPCodes.MSP_STATUS_EX), 250, true);
    };

    return { loadAuxiliaryData, startPolling };
}
