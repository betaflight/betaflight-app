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
import { useMavlinkStore } from "../stores/mavlink";
import { useMavlinkParamsStore } from "../stores/mavlinkParams";

/**
 * Reads the MAVLink settings of each vehicle once it says it serves them; another vehicle has its own.
 * Call it once, where the MAVLink panels are hosted.
 */
export function useMavlinkSettingsRead(): void {
    const mavlink = useMavlinkStore();
    const params = useMavlinkParamsStore();
    /** The vehicle a read was started for. A read that failed is not repeated until the user asks. */
    let startedFor: number | null = null;

    watch(
        () => ({
            vehicle: mavlink.vehicle ? mavlink.vehicleId : null,
            ready: mavlink.supportsParams && mavlink.vehicleAlive,
            // Another load (the CLI list, a reload) blocks this read; it starts when that load ends.
            loading: params.loading,
        }),
        ({ vehicle, ready, loading }) => {
            if (vehicle === null || !ready || loading || startedFor === vehicle || params.loadedFrom === "mavlink") {
                return;
            }
            startedFor = vehicle;
            params.load().catch((error: unknown) => {
                console.warn("MAVLink settings: the read failed", error);
            });
        },
        { immediate: true },
    );
}
