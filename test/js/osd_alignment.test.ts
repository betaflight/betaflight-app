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

import { describe, expect, it } from "vitest";
import { OSD } from "../../src/components/tabs/osd/osd";
import { packAlignment, unpackAlignment, type OsdAlignment } from "../../src/stores/osd";
import {
    clampArrayPreviewPosition,
    clampStringPreviewPosition,
    forEachPreviewCell,
    previewAnchor,
    previewDropAnchor,
    previewStart,
} from "../../src/composables/useOsdPreview";

const hd = { x: 53, y: 20, total: 1060 };
const row = 6 * hd.x;

function renderRows(preview: string[], alignment: OsdAlignment, column: number) {
    const size = { x: 7, y: preview.length, total: 7 * preview.length };
    const cells = Array<string>(size.total).fill(".");
    forEachPreviewCell({ preview, alignment }, column, size, (index, code) => {
        cells[index] = String.fromCodePoint(code);
    });
    return preview.map((_, y) => cells.slice(y * size.x, (y + 1) * size.x).join(""));
}

describe("OSD text anchors", () => {
    it("keeps the right edge on the last HD column after a drop and a change of width", () => {
        const field = { position: 0, preview: "A399.7m", alignment: "right" as const };
        const start = clampStringPreviewPosition(field, row + 52, hd, 6);
        field.position = previewAnchor(field, start, hd);
        expect(field.position).toBe(row + 52);
        expect(previewStart(field, hd)).toBe(row + 46);

        field.preview = "A9.5m";
        expect(previewStart(field, hd)).toBe(row + 48);
        field.preview = "A-123.5m";
        expect(previewStart(field, hd)).toBe(row + 45);
    });
    it("anchors supplementary characters by the rendered OSD cells", () => {
        const field = { position: row + 10, preview: "😀A", alignment: "right" as const };

        expect(clampStringPreviewPosition(field, row + 52, hd, 6)).toBe(row + 51);
        expect(previewStart(field, hd)).toBe(row + 9);

        const cells: Array<[number, number]> = [];
        forEachPreviewCell(field, field.position, hd, (index, code) => cells.push([index, code]));
        expect(cells).toEqual([
            [row + 9, 0x1f600],
            [row + 10, 65],
        ]);
    });

    it("keeps the original anchor when wider altitude text clamps to the left edge and the drag returns", () => {
        const field = { position: row + 4, preview: "A399.7m", alignment: "right" as const, ignoreSize: false };
        const drag = { startIdx: previewStart(field, hd), grabbedCell: row + 2 };
        expect(drag.startIdx).toBe(row);
        expect(previewDropAnchor(field, row + 3, hd, drag)).toBe(row + 7);
        expect(previewDropAnchor(field, drag.grabbedCell + hd.x, hd, drag)).toBe(row + hd.x + 4);
        const anchor = previewDropAnchor(field, drag.grabbedCell, hd, drag);
        expect(anchor).toBe(row + 4);
        expect(previewStart({ ...field, position: anchor!, preview: "A399m" }, hd)).toBe(row);
    });

    it("keeps the short motor row in place when the widest row is clamped during a drag", () => {
        const field = { position: 2, preview: ["9", "22600"], alignment: "right" as const, ignoreSize: false };
        const drag = { startIdx: previewStart(field, hd), grabbedCell: 2 };
        const anchor = previewDropAnchor(field, drag.grabbedCell, hd, drag);
        expect(renderRows(field.preview, field.alignment, anchor!)).toEqual(["..9....", "22600.."]);
    });

    it("uses the right middle cell for even lengths and never crosses a row boundary", () => {
        const field = { position: row + 15, preview: "A42.5m", alignment: "center" as const };
        expect(previewStart(field, hd)).toBe(row + 12);
        expect(previewAnchor(field, row + 12, hd)).toBe(row + 15);
        field.preview = "A9.5m";
        expect(previewStart(field, hd)).toBe(row + 13);
        field.position = row;
        expect(previewStart(field, hd)).toBe(row);
        field.position = row + 52;
        expect(previewStart(field, hd)).toBe(row + 48);
    });

    it("preserves the original left edge when switching back from right alignment", () => {
        const field = { position: row + 48, preview: "H432m" };
        const right = { ...field, alignment: "right" as const };
        right.position = previewAnchor(right, previewStart(field, hd), hd);
        expect(previewAnchor({ ...field, alignment: "left" }, previewStart(right, hd), hd)).toBe(row + 48);
    });

    it("places the widest motor row at the HD edge even when a shorter row comes first", () => {
        const field = { preview: ["9100", "22600", "0", "423"], alignment: "right" as const };
        const start = clampArrayPreviewPosition(field, hd.total - 1, hd, 52);
        expect(start).toBe(16 * hd.x + 48);
        const position = previewAnchor(field, start!, hd);
        expect(position).toBe(16 * hd.x + 52);
        expect(previewStart({ ...field, position }, hd)).toBe(start);
        expect(renderRows(field.preview, "right", 6)).toEqual(["...9100", "..22600", "......0", "....423"]);
    });

    it("centers each frequency independently, including when only the longer rows need clamping", () => {
        const rows = ["99", "376", "8", "1000"];
        expect(renderRows(rows, "center", 3)).toEqual(["..99...", "..376..", "...8...", ".1000.."]);
        expect(renderRows(rows, "center", 6)).toEqual([".....99", "....376", "......8", "...1000"]);
    });

    it("keeps the fixed-width RC channel padding inside the anchored block", () => {
        const rows = ["-1000", "  545", "    0", " 1000"];
        expect(renderRows(rows, "right", 6)).toEqual(["..-1000", "..  545", "..    0", ".. 1000"]);
        expect(renderRows(rows, "left", 0)).toEqual(["-1000..", "  545..", "    0..", " 1000.."]);
    });

    it("clips horizon cells at the side edges instead of wrapping to an adjacent row", () => {
        const preview = Array.from({ length: 9 }, (_, i) => ({ x: i - 4, y: 1, sym: 1 }));
        const cells: number[] = [];
        forEachPreviewCell({ preview }, 1, hd, (index) => cells.push(index));
        expect(cells).toEqual([53, 54, 55, 56, 57, 58]);
        cells.length = 0;
        forEachPreviewCell({ preview }, 52, hd, (index) => cells.push(index));
        expect(cells).toEqual([101, 102, 103, 104, 105]);
    });

    it.each([0, 1, 2])("keeps the last visible GPS latitude character on the anchor for variant %i", (variant) => {
        const item = {
            name: "GPS_LAT",
            text: "osdTextElementGPSLat",
            desc: "osdDescElementGPSLat",
            index: 24,
            position: 52,
            variant,
            isVisible: [true],
            positionable: true,
            ignoreSize: false,
            preview: undefined,
        };
        const preview = OSD.generateGpsLatLongPreview({ ...OSD.data, displayItems: [item] }, item.name);
        if (preview === undefined) {
            throw new Error(`Missing latitude preview for variant ${variant}`);
        }
        let lastVisible = -1;
        forEachPreviewCell({ preview, alignment: "right" }, item.position, hd, (index, code) => {
            if (code !== 32) {
                lastVisible = index;
            }
        });
        expect(lastVisible).toBe(52);
    });

    it("saves the high bit as unsigned without replacing adjacent or reserved slots", () => {
        const words = [3, 0x80000000];
        packAlignment(words, 15, "right");
        packAlignment(words, 16, "center");
        expect(words.join(",")).toBe("2147483651,2147483649");
        expect(unpackAlignment(words, 15)).toBe("right");
        expect(unpackAlignment(words, 16)).toBe("center");
        expect(unpackAlignment(words, 31)).toBe("right");
        expect(unpackAlignment(words, 0)).toBeUndefined();
        expect(unpackAlignment([], 15)).toBeUndefined();
    });
});
