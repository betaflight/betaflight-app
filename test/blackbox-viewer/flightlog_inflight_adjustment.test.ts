/*
 * This file is part of Betaflight.
 *
 * Betaflight is free software. You can redistribute this software
 * and/or modify it under the terms of the GNU General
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

import { describe, expect, it } from "vitest";
import {
    FIRMWARE_TYPE_BASEFLIGHT,
    FIRMWARE_TYPE_BETAFLIGHT,
    FIRMWARE_TYPE_CLEANFLIGHT,
    FIRMWARE_TYPE_INAV,
    FIRMWARE_TYPE_UNKNOWN,
} from "../../src/blackbox-viewer/flightlog_fielddefs";
import { getInflightAdjustmentFunctions } from "../../src/blackbox-viewer/flightlog_inflight_adjustment";

const BF = FIRMWARE_TYPE_BETAFLIGHT;

// The names are what the event field ultimately shows, so asserting on them
// checks the contract the log reader relies on: `data.func` is an index into
// this table, and that index means different things in different firmware.
const namesFor = (version: string, firmwareType: number = BF) =>
    getInflightAdjustmentFunctions(firmwareType, version).map((f) => f.name);

describe("getInflightAdjustmentFunctions", () => {
    it("returns the base table for non-Betaflight firmware", () => {
        // The 2025.12 and 2026 changes are Betaflight's; other firmware must not
        // pick them up even when its version string happens to look newer.
        for (const firmwareType of [
            FIRMWARE_TYPE_CLEANFLIGHT,
            FIRMWARE_TYPE_INAV,
            FIRMWARE_TYPE_BASEFLIGHT,
            FIRMWARE_TYPE_UNKNOWN,
        ]) {
            expect(namesFor("2026.5.0", firmwareType)).not.toContain("LED Dimmer");
            expect(namesFor("2026.5.0", firmwareType)).not.toContain("Battery Profile");
            // "RC Rate Roll" is dropped only in Betaflight 2026.
            expect(namesFor("2026.5.0", firmwareType)).toContain("RC Rate Roll");
        }
    });

    it("falls back to the base table when the version cannot be coerced", () => {
        // A log without a Firmware revision header gives "0.0.0" (parseFirmwareRevision),
        // and semver.coerce("") is null: neither must throw.
        for (const version of ["0.0.0", "", "not-a-version", "garbage"]) {
            expect(() => getInflightAdjustmentFunctions(BF, version)).not.toThrow();
            expect(namesFor(version)).not.toContain("LED Dimmer");
        }
    });

    it("adds LED Dimmer at 2025.12.0 and keeps it through 2025.12.x", () => {
        expect(namesFor("2025.11.99")).not.toContain("LED Dimmer");
        expect(namesFor("2025.12.0").at(-1)).toBe("LED Dimmer");
        expect(namesFor("2025.12.5").at(-1)).toBe("LED Dimmer");
    });

    it("drops the four RC Rate/Expo entries and appends the two new ones at 2026.0.0", () => {
        const before = namesFor("2025.12.0");
        const after = namesFor("2026.0.0");

        for (const removed of ["RC Rate Roll", "RC Rate Pitch", "RC Expo Roll", "RC Expo Pitch"]) {
            expect(before).toContain(removed);
            expect(after).not.toContain(removed);
        }

        expect(after.slice(-2)).toEqual(["Master Multiplier", "Battery Profile"]);
        // 36 (2025) − 4 (removed) + 2 (appended) = 34
        expect(after).toHaveLength(34);
    });

    it("keeps the survivors in their original order", () => {
        // If remove: [25, 26, 27, 28] ever went stale (e.g. someone inserts into the
        // base table above index 25), this diff is what fails first.
        const removed = ["RC Rate Roll", "RC Rate Pitch", "RC Expo Roll", "RC Expo Pitch"];
        const survivors = namesFor("2025.12.0").filter((n) => !removed.includes(n));
        expect(namesFor("2026.0.0").slice(0, -2)).toEqual(survivors);
    });

    it("applies the 2026 changes for every later version", () => {
        expect(namesFor("2027.5.0")).toEqual(namesFor("2026.0.0"));
    });

    it("keeps index 0/1 stable across versions", () => {
        // The whole point of versioning the table: an old log's data.func must keep
        // resolving to the same function. None and RC Rate sit before every change.
        for (const version of ["4.5.0", "2025.12.0", "2026.0.0"]) {
            const table = getInflightAdjustmentFunctions(BF, version);
            expect(table[0].name).toBe("None");
            expect(table[1].name).toBe("RC Rate");
        }
    });

    it("shifts index 25 to the next surviving entry in 2026.0.0", () => {
        // Index 25 in 2026 was index 29 in 2025 (four entries removed before it).
        // data.func = 25 therefore means "RC Rate Roll" on 2025.12 and "PID Audio"
        // on 2026.0 — exactly the mismatch this file exists to resolve.
        const v2025 = getInflightAdjustmentFunctions(BF, "2025.12.0");
        const v2026 = getInflightAdjustmentFunctions(BF, "2026.0.0");
        expect(v2025[25].name).toBe("RC Rate Roll");
        expect(v2026[25].name).toBe(v2025[29].name);
    });

    it("preserves scale and scalef for carried-over entries and uses 1/1 for the new ones", () => {
        const v2026 = getInflightAdjustmentFunctions(BF, "2026.0.0");

        expect(v2026.find((f) => f.name === "RC Rate")).toEqual({ name: "RC Rate", scale: 0.01 });
        expect(v2026.find((f) => f.name === "Pitch & Roll I")).toEqual({
            name: "Pitch & Roll I",
            scale: 0.001,
            scalef: 0.1,
        });
        for (const name of ["Master Multiplier", "Battery Profile"]) {
            expect(v2026.find((f) => f.name === name)).toEqual({ name, scale: 1, scalef: 1 });
        }
        expect(getInflightAdjustmentFunctions(BF, "2025.12.0").find((f) => f.name === "LED Dimmer")).toEqual({
            name: "LED Dimmer",
            scale: 1,
            scalef: 1,
        });
    });

    it("does not leak changes between calls or mutate the base table", () => {
        // applyOps() spreads the base before touching it; a stray `push` on a shared
        // array would make the 2026 append show up in the 2025 table on the next call.
        const before = getInflightAdjustmentFunctions(BF, "2025.12.0");
        getInflightAdjustmentFunctions(BF, "2026.0.0");
        const after = getInflightAdjustmentFunctions(BF, "2025.12.0");

        expect(after).not.toBe(before);
        expect(after.map((f) => f.name)).toEqual(before.map((f) => f.name));
        expect(after).not.toContainEqual({ name: "Battery Profile", scale: 1, scalef: 1 });
    });
});
