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

import { FIRMWARE_TYPE_BETAFLIGHT, isBetaflightFrom } from "./flightlog_fielddefs";

export interface InflightAdjustmentFunction {
    name: string;
    scale?: number;
    scalef?: number;
}

// Entries shared by every firmware that logs INFLIGHT_ADJUSTMENT. ID 0..8 match
// across Betaflight, Cleanflight, Baseflight and iNav; from ID 9 iNav assigns
// ADJUSTMENT_PITCH_ROLL_FF (and diverges further), so the fallback for
// non-Betaflight firmware must stop here — resolving ID 9 to Betaflight's
// "Yaw P" would show the wrong name and scale its value by 0.1.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_COMMON: readonly InflightAdjustmentFunction[] = [
    { name: "None" },
    { name: "RC Rate", scale: 0.01 },
    { name: "RC Expo", scale: 0.01 },
    { name: "Throttle Expo", scale: 0.01 },
    { name: "Pitch & Roll Rate", scale: 0.01 },
    { name: "Yaw rate", scale: 0.01 },
    { name: "Pitch & Roll P", scale: 0.1, scalef: 1 },
    { name: "Pitch & Roll I", scale: 0.001, scalef: 0.1 },
    { name: "Pitch & Roll D", scalef: 1000 },
];

// Betaflight-only from ID 9 onwards. Its IDs do not line up with iNav's.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_BETAFLIGHT_PRE_2025_12: readonly InflightAdjustmentFunction[] = [
    { name: "Yaw P", scale: 0.1, scalef: 1 },
    { name: "Yaw I", scale: 0.001, scalef: 0.1 },
    { name: "Yaw D", scalef: 1000 },
    { name: "Rate Profile" },
    { name: "Pitch Rate", scale: 0.01 },
    { name: "Roll Rate", scale: 0.01 },
    { name: "Pitch P", scale: 0.1, scalef: 1 },
    { name: "Pitch I", scale: 0.001, scalef: 0.1 },
    { name: "Pitch D", scalef: 1000 },
    { name: "Roll P", scale: 0.1, scalef: 1 },
    { name: "Roll I", scale: 0.001, scalef: 0.1 },
    { name: "Roll D", scalef: 1000 },
    { name: "RC Rate Yaw", scale: 0.01 },
    { name: "Pitch & Roll F", scale: 1, scalef: 1 },
    { name: "F Transition", scale: 1, scalef: 1 },
    { name: "Horizon Strength", scale: 1, scalef: 1 },
    { name: "RC Rate Roll", scale: 0.01, scalef: 1 },
    { name: "RC Rate Pitch", scale: 0.01, scalef: 1 },
    { name: "RC Expo Roll", scale: 0.01, scalef: 1 },
    { name: "RC Expo Pitch", scale: 0.01, scalef: 1 },
    { name: "PID Audio", scale: 1, scalef: 1 },
    { name: "PITCH_F", scale: 1, scalef: 1 },
    { name: "ROLL_F", scale: 1, scalef: 1 },
    { name: "YAW_F", scale: 1, scalef: 1 },
    { name: "OSD Profile", scale: 1, scalef: 1 },
    { name: "LED Profile", scale: 1, scalef: 1 },
];

// Betaflight's table before 2025.12 = COMMON + Betaflight extensions.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_BEFORE_2025_12: readonly InflightAdjustmentFunction[] = [
    ...INFLIGHT_ADJUSTMENT_FUNCTIONS_COMMON,
    ...INFLIGHT_ADJUSTMENT_FUNCTIONS_BETAFLIGHT_PRE_2025_12,
];

// Removed in 2026.6.0 (betaflight/betaflight#15210). Matched by name so an insert
// earlier in the table cannot silently shift the wrong entries out.
const REMOVED_IN_2026_6: readonly string[] = ["RC Rate Roll", "RC Rate Pitch", "RC Expo Roll", "RC Expo Pitch"];

// Added in 2026.6.0, appended after the removals above.
const ADDED_IN_2026_6: readonly InflightAdjustmentFunction[] = [
    { name: "Master Multiplier", scale: 1, scalef: 1 },
    { name: "Battery Profile", scale: 1, scalef: 1 },
];

export function getInflightAdjustmentFunctions(
    firmwareType: number,
    firmwareVersion: string,
): readonly InflightAdjustmentFunction[] {
    if (firmwareType !== FIRMWARE_TYPE_BETAFLIGHT) {
        // Only the IDs that match across firmwares. From ID 9 iNav assigns
        // ADJUSTMENT_PITCH_ROLL_FF (and diverges further), so Betaflight's
        // "Yaw P".."LED Profile" would mislabel its events.
        return INFLIGHT_ADJUSTMENT_FUNCTIONS_COMMON;
    }

    // Copy, so the module-level table is never mutated between calls.
    const list: InflightAdjustmentFunction[] = [...INFLIGHT_ADJUSTMENT_FUNCTIONS_BEFORE_2025_12];

    if (isBetaflightFrom(firmwareType, firmwareVersion, "2025.12.0")) {
        list.push({ name: "LED Dimmer", scale: 1, scalef: 1 });
    }

    if (isBetaflightFrom(firmwareType, firmwareVersion, "2026.6.0")) {
        for (const name of REMOVED_IN_2026_6) {
            const index = list.findIndex((f) => f.name === name);
            if (index !== -1) {
                list.splice(index, 1);
            }
        }
        list.push(...ADDED_IN_2026_6);
    }

    return list;
}
