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

import semver from "semver";
import { FIRMWARE_TYPE_BETAFLIGHT } from "./flightlog_fielddefs";

export interface InflightAdjustmentFunction {
    name: string;
    scale?: number;
    scalef?: number;
}

type VersionOps = {
    /** Remove. The indexes are before this remove. */
    remove?: number[];
    /** Insert. The indexes are after remove. */
    insert?: { at: number; entry: InflightAdjustmentFunction }[];
    /** Append to end. */
    append?: InflightAdjustmentFunction[];
};

// Entries present in every firmware that logs INFLIGHT_ADJUSTMENT (Betaflight,
// Cleanflight, iNav). ID 0..20 — the table as it stood before Betaflight started
// extending it. iNav keeps IDs 0..8 only: from ID 9 (ADJUSTMENT_PITCH_ROLL_FF) its
// IDs differ, so non-Betaflight logs decode as they did before this change.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_BASE: readonly InflightAdjustmentFunction[] = [
    { name: "None" },
    { name: "RC Rate", scale: 0.01 },
    { name: "RC Expo", scale: 0.01 },
    { name: "Throttle Expo", scale: 0.01 },
    { name: "Pitch & Roll Rate", scale: 0.01 },
    { name: "Yaw rate", scale: 0.01 },
    { name: "Pitch & Roll P", scale: 0.1, scalef: 1 },
    { name: "Pitch & Roll I", scale: 0.001, scalef: 0.1 },
    { name: "Pitch & Roll D", scalef: 1000 },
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
];

// Betaflight-only extensions layered on top of BASE. Non-Betaflight firmware must
// not see these: iNav assigns its own meanings to the IDs from 21 up (e.g.
// ADJUSTMENT_YAW_FF at 21 on 7.1.0), so resolving them with these names and
// scales would show the wrong function and scale its value.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_BETAFLIGHT_PRE_2025_12: readonly InflightAdjustmentFunction[] = [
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

// Betaflight's pre-2025.12 table = BASE + Betaflight extensions. This is what
// VERSION_CHANGES below operates on, so the ops' indexes (25..28, and the
// 2025.12 append) refer to this combined list, exactly as before this change.
const INFLIGHT_ADJUSTMENT_FUNCTIONS_BEFORE_2025_12: readonly InflightAdjustmentFunction[] = [
    ...INFLIGHT_ADJUSTMENT_FUNCTIONS_BASE,
    ...INFLIGHT_ADJUSTMENT_FUNCTIONS_BETAFLIGHT_PRE_2025_12,
];

const VERSION_CHANGES: { from: string; ops: VersionOps }[] = [
    {
        from: "2025.12.0",
        ops: {
            append: [{ name: "LED Dimmer", scale: 1, scalef: 1 }],
        },
    },
    {
        from: "2026.0.0",
        ops: {
            // Remove "RC Rate Roll", "RC Rate Pitch", "RC Expo Roll", "RC Expo Pitch"
            remove: [25, 26, 27, 28],
            // Append 2026 new fields
            append: [
                { name: "Master Multiplier", scale: 1, scalef: 1 },
                { name: "Battery Profile", scale: 1, scalef: 1 },
            ],
        },
    },
];

function applyOps(base: InflightAdjustmentFunction[], ops: VersionOps): InflightAdjustmentFunction[] {
    let result = [...base];

    // 1. remove
    if (ops.remove) {
        const dead = new Set(ops.remove);
        result = result.filter((_, i) => !dead.has(i));
    }

    // 2. insert
    if (ops.insert) {
        for (const { at, entry } of [...ops.insert].sort((a, b) => b.at - a.at)) {
            result.splice(at, 0, entry);
        }
    }

    // 3. append
    if (ops.append) {
        result.push(...ops.append);
    }

    return result;
}

export function getInflightAdjustmentFunctions(
    firmwareType: number,
    firmwareVersion: string,
): readonly InflightAdjustmentFunction[] {
    if (firmwareType !== FIRMWARE_TYPE_BETAFLIGHT) {
        // Only the IDs shared with other firmware. Betaflight-only entries
        // (ID 21+) would mislabel iNav's own functions there — e.g. iNav
        // 7.1.0's ADJUSTMENT_YAW_FF at ID 21 would resolve to "RC Rate Yaw"
        // with scale 0.01, showing the wrong name and dividing the value by 100.
        return INFLIGHT_ADJUSTMENT_FUNCTIONS_BASE;
    }

    const v = semver.coerce(firmwareVersion);
    if (!v) {
        return INFLIGHT_ADJUSTMENT_FUNCTIONS_BEFORE_2025_12;
    }

    let result: InflightAdjustmentFunction[] = [...INFLIGHT_ADJUSTMENT_FUNCTIONS_BEFORE_2025_12];
    for (const change of VERSION_CHANGES) {
        if (semver.gte(v, change.from)) {
            result = applyOps(result, change.ops);
        }
    }
    return result;
}
