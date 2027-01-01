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

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateJsonSchema, type JsonSchema } from "../../src/js/utils/jsonSchema";

const vtxSchema: JsonSchema = JSON.parse(
    readFileSync(resolve("resources/jsonschema/vtxconfig_schema-1.0.json"), "utf8"),
);

function vtxTable() {
    return {
        description: "Betaflight VTX Config file for SmartAudio 2.0 (US version)",
        version: "1.0",
        vtx_table: {
            bands_list: [
                {
                    name: "BOSCAM_A",
                    letter: "A",
                    is_factory_band: true,
                    frequencies: [5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725],
                },
            ],
            powerlevels_list: [
                { value: 0, label: "25 " },
                { value: 1, label: "200" },
            ],
        },
    };
}

describe("validateJsonSchema", () => {
    it("accepts a valid VTX table", () => {
        expect(validateJsonSchema(vtxSchema, vtxTable())).toBeUndefined();
    });

    it("rejects a VTX table without a required field", () => {
        const table: Partial<ReturnType<typeof vtxTable>> = vtxTable();
        delete table.vtx_table;
        expect(validateJsonSchema(vtxSchema, table)).toBe("#: missing vtx_table");
    });

    it("rejects a nested value of the wrong type", () => {
        const table = vtxTable();
        (table.vtx_table.bands_list[0].frequencies as unknown[])[2] = 5825.5;
        expect(validateJsonSchema(vtxSchema, table)).toBe("#/vtx_table/bands_list/0/frequencies/2: expected integer");

        const other = vtxTable();
        (other.vtx_table.powerlevels_list[1] as Record<string, unknown>).label = 200;
        expect(validateJsonSchema(vtxSchema, other)).toBe("#/vtx_table/powerlevels_list/1/label: expected string");
    });

    it("rejects a missing field inside an array item", () => {
        const table = vtxTable();
        delete (table.vtx_table.bands_list[0] as Partial<(typeof table.vtx_table.bands_list)[0]>).letter;
        expect(validateJsonSchema(vtxSchema, table)).toBe("#/vtx_table/bands_list/0: missing letter");
    });

    it("rejects a string that does not match the pattern", () => {
        const table = vtxTable();
        table.description = "two\nlines";
        expect(validateJsonSchema(vtxSchema, table)).toBe("#/description: does not match ^(.*)$");
    });

    it("rejects a root that is not an object", () => {
        expect(validateJsonSchema(vtxSchema, [])).toBe("#: expected object");
        expect(validateJsonSchema(vtxSchema, null)).toBe("#: expected object");
    });

    it("accepts any of several types", () => {
        const schema: JsonSchema = { type: ["string", "null"] };
        expect(validateJsonSchema(schema, null)).toBeUndefined();
        expect(validateJsonSchema(schema, "x")).toBeUndefined();
        expect(validateJsonSchema(schema, 1)).toBe("#: expected string or null");
    });

    it("throws on a keyword it does not implement, even where the value does not reach it", () => {
        const schema = { type: "array", items: { type: "integer", minimum: 0 } } as JsonSchema;
        expect(() => validateJsonSchema(schema, [])).toThrow('Unsupported JSON Schema keyword "minimum" at #/items');
    });
});
