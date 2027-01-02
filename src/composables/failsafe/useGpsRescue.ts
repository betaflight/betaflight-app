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

import { computed, ref } from "vue";
import semver from "semver";
import { API_VERSION_1_41, API_VERSION_1_46, API_VERSION_1_48 } from "@/js/data_storage";
import MSP from "@/js/msp";
import MSPCodes from "@/js/msp/MSPCodes";
import { mspHelper } from "@/js/msp/MSPHelper";
import { useFlightControllerStore } from "@/stores/fc";
import type { GpsRescueConfig } from "@/stores/fc.types";
import { getSetting, getSettingInfo, setSetting } from "@/composables/useMspSetting";

type Field = keyof GpsRescueConfig;

// Use the same units and lookup indices as MSP_GPS_RESCUE.
const settings: [Field, string, string[]?][] = [
    ["altitudeMode", "gps_rescue_alt_mode", ["MAX_ALT", "FIXED_ALT", "CURRENT_ALT"]],
    ["returnAltitudeM", "gps_rescue_return_alt"],
    ["initialClimbM", "gps_rescue_initial_climb"],
    ["ascendRate", "gps_rescue_ascend_rate"],
    ["groundSpeed", "gps_rescue_ground_speed"],
    ["descentDistanceM", "gps_rescue_descent_dist"],
    ["descendRate", "gps_rescue_descend_rate"],
    ["minStartDistM", "gps_rescue_min_start_dist"],
    ["minSats", "gps_rescue_min_sats"],
    ["allowArmingWithoutFix", "gps_rescue_allow_arming_without_fix", ["OFF", "ON"]],
    ["sanityChecks", "gps_rescue_sanity_checks", ["RESCUE_SANITY_OFF", "RESCUE_SANITY_ON", "RESCUE_SANITY_FS_ONLY"]],
    ["angle", "ap_max_angle"],
    ["throttleMin", "ap_throttle_min"],
    ["throttleMax", "ap_throttle_max"],
    ["throttleHover", "ap_hover_throttle"],
];

export function useGpsRescue() {
    const fc = useFlightControllerStore();
    const loaded = ref<Partial<GpsRescueConfig>>({});
    const minStartDist = ref<{ min: number; max: number }>();
    let legacy = false;

    async function loadGpsRescue() {
        loaded.value = {};
        minStartDist.value = undefined;
        legacy = false;
        const { apiVersion, buildOptions } = fc.config;
        if (semver.lt(apiVersion, API_VERSION_1_41)) return;

        // An unknown name and an unsupported command give the same error. Probe a
        // setting that exists even on builds without GPS Rescue.
        const hasNamedSettings =
            semver.gte(apiVersion, API_VERSION_1_48) &&
            (await getSetting("failsafe_delay", { rejectMalformed: true })) !== null;
        if (hasNamedSettings) {
            await loadNamedSettings();
        } else if (!buildOptions.includes("USE_WING")) {
            await loadLegacyRescue(apiVersion);
        }
    }

    async function loadLegacyRescue(apiVersion: string) {
        const reply = await MSP.promise(MSPCodes.MSP_GPS_RESCUE);
        if (reply?.unsupported) return;
        const expectedLength = semver.gte(apiVersion, API_VERSION_1_46) ? 26 : 24;
        if (reply && reply.length < expectedLength) {
            throw new Error("Incomplete GPS Rescue configuration");
        }
        legacy = true;
        loaded.value = { ...fc.gpsRescue };
    }

    async function loadNamedSettings() {
        const values: Partial<GpsRescueConfig> = {};
        for (const [key, name, lookup] of settings) {
            // A late reply to a retry can carry the previous name. Stop the batch
            // instead of hiding each subsequent field as unavailable.
            const text = await getSetting(name, { rejectMalformed: true });
            if (text === null) continue;
            const value = lookup ? lookup.indexOf(text) : Number(text);
            if (!text || !Number.isInteger(value) || value < 0) {
                throw new Error(`Invalid value for ${name}`);
            }
            values[key] = value;
            if (key === "minStartDistM") {
                // Wings can have a much larger minimum start distance.
                const info = await getSettingInfo(name);
                if (info && info.min !== null && info.max !== null) {
                    minStartDist.value = { min: info.min, max: info.max };
                }
            }
        }
        // Autopilot settings can exist without GPS Rescue.
        if (!settings.some(([key, name]) => name.startsWith("gps_rescue_") && key in values)) return;
        Object.assign(fc.gpsRescue, values);
        loaded.value = values;
    }

    function hasRescueField(key: Field) {
        return key in loaded.value;
    }

    const changed = computed(() =>
        settings.filter(([key]) => hasRescueField(key) && loaded.value[key] !== fc.gpsRescue[key]),
    );
    const rescueChanged = computed(() => changed.value.length > 0);

    function markRescueSaved() {
        for (const [key] of changed.value) loaded.value[key] = fc.gpsRescue[key];
    }

    async function saveGpsRescue() {
        if (!rescueChanged.value) return;
        // A failed write can change RAM. Keep each edit pending until EEPROM
        // succeeds, even if the user restores the original value before retrying.
        const edits = changed.value;
        for (const [key] of edits) loaded.value[key] = undefined;

        if (legacy) {
            const code = MSPCodes.MSP_SET_GPS_RESCUE;
            const reply = await MSP.promise(code, mspHelper.crunch(code));
            if (reply?.unsupported) throw new Error("Flight controller refused GPS Rescue configuration");
            return;
        }

        for (const [key, name, lookup] of edits) {
            const value = fc.gpsRescue[key];
            const text = lookup ? lookup[value] : String(value);
            if (!text || (await setSetting(name, text)) !== text || (await getSetting(name)) !== text) {
                throw new Error(`Could not verify ${name}`);
            }
        }
    }

    return { loadGpsRescue, saveGpsRescue, hasRescueField, minStartDist, rescueChanged, markRescueSaved };
}
