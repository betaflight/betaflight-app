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

import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { OSD } from "../../../src/components/tabs/osd/osd";
import { API_VERSION_1_49, API_VERSION_1_50 } from "../../../src/js/data_storage";
import { SYM } from "../../../src/js/utils/osdFont";
import { useFlightControllerStore } from "../../../src/stores/fc";

// OSD_MOTOR_TEMP_EST is the last entry of the firmware's osd_items_e (betaflight/betaflight#15848)
function selectFields(apiVersion: string, buildOptions: string[], statorDiameter: number) {
    const fcStore = useFlightControllerStore();
    fcStore.config.apiVersion = apiVersion;
    fcStore.config.buildOptions = buildOptions;
    fcStore.motorConfig.motor_stator_diameter = statorDiameter;
    OSD.loadDisplayFields();
    OSD.chooseFields();
    const names = (fields: { name: string }[]) => fields.map((field) => field.name);
    return {
        display: names(OSD.constants.DISPLAY_FIELDS),
        statistics: names(OSD.constants.STATISTIC_FIELDS),
        warnings: names(OSD.constants.WARNINGS),
    };
}

describe("OSD motor temperature estimate", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        useFlightControllerStore().resetState();
        SYM.loadSymbols();
        OSD.initData();
    });

    it.each([
        { buildOptions: [], before: ["DECIMAL_COMPASS_BAR"] },
        { buildOptions: ["USE_PITOT"], before: ["PITOT_AIRSPEED", "DECIMAL_COMPASS_BAR"] },
        { buildOptions: ["USE_RADAR"], before: ["DECIMAL_COMPASS_BAR", "RADAR_PEER", "RADAR_HUD"] },
    ])("is the last element, statistic and warning with $buildOptions", ({ buildOptions, before }) => {
        const fields = selectFields(API_VERSION_1_50, buildOptions, 22);

        expect(fields.display.slice(-before.length - 1)).toEqual([...before, "MOTOR_TEMP_EST"]);
        expect(fields.statistics.at(-1)).toBe("STAT_MOTOR_TEMP_EST");
        expect(fields.warnings.at(-1)).toBe("MOTOR_TEMP");
    });

    it.each([
        { reason: "the firmware does not report the stator size", apiVersion: API_VERSION_1_50, statorDiameter: 0 },
        { reason: "the API is older than 1.50", apiVersion: API_VERSION_1_49, statorDiameter: 22 },
    ])("is absent when $reason", ({ apiVersion, statorDiameter }) => {
        const fields = selectFields(apiVersion, [], statorDiameter);

        expect(fields.display).not.toContain("MOTOR_TEMP_EST");
        expect(fields.statistics).not.toContain("STAT_MOTOR_TEMP_EST");
        expect(fields.warnings).not.toContain("MOTOR_TEMP");
    });

    it("separates the previewed temperatures as the firmware does", () => {
        const { MOTOR_TEMP_EST } = OSD.ALL_DISPLAY_FIELDS;
        const preview = (unit_mode: number) =>
            (MOTOR_TEMP_EST.preview as (osdData: object) => string)({ ...OSD.data, unit_mode });

        expect(preview(1)).toContain(" 48  51  47  52");
        expect(preview(0)).toContain("118 123 116 125");
    });
});
