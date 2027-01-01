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

import { ref, computed, watch } from "vue";
import { isTextPreview, useOsdStore, type OsdDisplayItem, type OsdPreview } from "@/stores/osd";
import { FONT } from "@/js/utils/osdFont";

/** The screen size in characters, as the OSD store keeps it. */
export interface OsdDisplaySize {
    x: number;
    y: number;
    total: number;
}

export interface PreviewLimits {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

/** One character cell of the preview grid. */
export interface PreviewCell {
    /** The display item drawn in this cell, or null for background. */
    field: OsdDisplayItem | null;
    charCode: number;
    /** Offset of the cell within its element's preview; null for background. */
    x: number | null;
    y: number | null;
    /** Data URI of the character image. */
    img: string;
}

/** A character taken from a string iterator always has a code point. */
function codePoint(char: string): number {
    return char.codePointAt(0) ?? 0;
}

function codePointWidth(text: string): number {
    return Array.from(text).length;
}

function textWidth(preview: string | string[]): number {
    return typeof preview === "string"
        ? codePointWidth(preview)
        : preview.reduce((width, line) => Math.max(width, codePointWidth(line)), 0);
}

// Helper: Search limits of an element (ported from legacy OSD.searchLimitsElement)
// Moved to outer scope to reduce complexity
function searchLimitsElement(arrayElements: OsdPreview | null | undefined): PreviewLimits {
    const limits = {
        minX: 0,
        maxX: 0,
        minY: 0,
        maxY: 0,
    };

    if (!arrayElements || arrayElements.length === 0) {
        return limits;
    }

    if (isTextPreview(arrayElements)) {
        limits.maxX = textWidth(arrayElements);
        limits.maxY = typeof arrayElements === "string" ? 0 : arrayElements.length;
    } else {
        // Seed from the first cell: all cells may sit on one side of the anchor.
        limits.minX = arrayElements[0].x;
        limits.maxX = limits.minX;
        limits.minY = arrayElements[0].y;
        limits.maxY = limits.minY;
        for (const { x, y } of arrayElements) {
            limits.minX = Math.min(x, limits.minX);
            limits.maxX = Math.max(x, limits.maxX);
            limits.minY = Math.min(y, limits.minY);
            limits.maxY = Math.max(y, limits.maxY);
        }
    }
    return limits;
}

// Helper: Draw to buffer with Z-order check (ported from legacy OSD.drawByOrder)
// Moved to outer scope
function drawByOrder(
    buffer: PreviewCell[],
    selectedPosition: number,
    field: OsdDisplayItem,
    charCode: number,
    x: number,
    y: number,
): void {
    // Check if position is within bounds
    if (selectedPosition < 0 || selectedPosition >= buffer.length) {
        return;
    }

    // Check if there is already a field at this position with higher priority
    const existing = buffer[selectedPosition];
    if (existing?.field) {
        const oldField = existing.field;
        // If old field has draw_order and new one doesn't or has lower, don't overwrite
        if (
            oldField.draw_order !== undefined &&
            (field.draw_order === undefined || field.draw_order < oldField.draw_order)
        ) {
            return;
        }
    }

    // Overwrite
    buffer[selectedPosition] = {
        field: field,
        charCode: charCode,
        x: x,
        y: y,
        img: FONT.draw(charCode), // Compute image URL immediately
    };
}

function createEmptyPreviewBuffer(displaySize: OsdDisplaySize): PreviewCell[] {
    const buffer = new Array<PreviewCell>(displaySize.total);
    const emptyChar = codePoint(" ");
    const emptyImg = FONT.draw(emptyChar);

    for (let i = 0; i < displaySize.total; i++) {
        buffer[i] = {
            field: null,
            charCode: emptyChar,
            x: null,
            y: null,
            img: emptyImg,
        };
    }

    return buffer;
}

function normalizeSelectedPosition(position: number, totalSize: number): number {
    return ((position % totalSize) + totalSize) % totalSize;
}

type PreviewItem = Pick<OsdDisplayItem, "preview" | "alignment">;
type PositionedItem = PreviewItem & Pick<OsdDisplayItem, "position">;

function anchorOffset(field: PreviewItem, width: number): number {
    if (field.alignment === "right") {
        return Math.max(0, width - 1);
    }
    return field.alignment === "center" ? Math.floor(width / 2) : 0;
}

function textStart(field: PreviewItem, position: number, width: number, columns: number): number {
    if (!field.alignment || field.alignment === "left") {
        return position;
    }
    const x = position % columns;
    const start = Math.max(0, Math.min(x - anchorOffset(field, width), columns - width));
    return position - x + start;
}

/** Place the block by its widest row, but draw each row against the same FC anchor. */
export function previewStart(field: PositionedItem, displaySize: OsdDisplaySize): number {
    const position = normalizeSelectedPosition(field.position, displaySize.total);
    return isTextPreview(field.preview)
        ? textStart(field, position, textWidth(field.preview), displaySize.x)
        : position;
}

export function previewAnchor(field: PreviewItem, start: number, displaySize: OsdDisplaySize): number {
    if (!field.alignment || field.alignment === "left" || !isTextPreview(field.preview)) {
        return start;
    }
    const width = Math.min(textWidth(field.preview), displaySize.x);
    const x = start % displaySize.x;
    return start - x + Math.min(x, displaySize.x - width) + anchorOffset(field, width);
}

/** The grid and drag ghost must use the same row offsets and clipping. */
export function forEachPreviewCell(
    field: PreviewItem,
    anchor: number,
    displaySize: OsdDisplaySize,
    draw: (position: number, charCode: number, x: number, y: number) => void,
): void {
    const { preview } = field;
    if (!preview) {
        return;
    }
    const origin = normalizeSelectedPosition(anchor, displaySize.total);
    if (!isTextPreview(preview)) {
        const column = origin % displaySize.x;
        for (const { x, y, sym } of preview) {
            if (column + x >= 0 && column + x < displaySize.x) {
                draw(origin + x + y * displaySize.x, sym, x, y);
            }
        }
        return;
    }

    const maxWidth = field.alignment && field.alignment !== "left" ? displaySize.x : Infinity;
    function drawLine(line: string, y: number) {
        const start = textStart(field, origin, codePointWidth(line), displaySize.x) + y * displaySize.x;
        let x = 0;
        for (const char of line) {
            if (x === maxWidth) {
                break;
            }
            draw(start + x, codePoint(char), x, y);
            x++;
        }
    }

    if (typeof preview === "string") {
        drawLine(preview, 0);
    } else {
        for (let y = 0; y < preview.length; y++) {
            drawLine(preview[y], y);
        }
    }
}

export function useOsdPreview() {
    const store = useOsdStore();
    const previewBuffer = ref<PreviewCell[]>([]);

    // Main function to compute the preview buffer
    function updatePreviewBuffer() {
        const displaySize = store.displaySize;
        const currentProfile = store.currentPreviewProfile;
        const displayItems = store.displayItems;
        const newBuffer = createEmptyPreviewBuffer(displaySize);

        // Iterate over all display items
        for (const field of displayItems) {
            if (!field.isVisible?.[currentProfile]) {
                continue;
            }
            forEachPreviewCell(field, field.position, displaySize, (position, charCode, x, y) => {
                drawByOrder(newBuffer, position, field, charCode, x, y);
            });
        }

        previewBuffer.value = newBuffer;
    }

    // Computed property to return buffer as rows for easier rendering
    const previewRows = computed(() => {
        const rows: PreviewCell[][] = [];
        const width = store.displaySize.x;
        if (!width || previewBuffer.value.length === 0) {
            return rows;
        }

        for (let i = 0; i < previewBuffer.value.length; i += width) {
            rows.push(previewBuffer.value.slice(i, i + width));
        }
        return rows;
    });

    // Initial update — only run if font data is already loaded to avoid empty renders.
    // The OsdTab component calls updatePreviewBuffer() explicitly after loading the font.
    if (FONT.data?.characters?.length) {
        updatePreviewBuffer();
    }

    // Watch for changes that require re-rendering.
    // Use deep: false — the component calls updatePreviewBuffer() imperatively after
    // mutations, so we only need to react to reference replacements (e.g. full reload).
    watch(
        [
            () => store.displayItems,
            () => store.currentPreviewProfile,
            () => store.displaySize.total,
            () => store.displaySize.x,
        ],
        () => {
            updatePreviewBuffer();
        },
        { deep: false },
    );

    return {
        previewBuffer,
        previewRows,
        updatePreviewBuffer,
        searchLimitsElement,
    };
}

/**
 * Clamp the position of a string OSD element (1D string) to screen bounds.
 * @param position - The proposed grid index.
 * @param cursorY - The row the user cursor is pointing to.
 * @returns The clamped position grid index.
 */
export function clampStringPreviewPosition(
    displayItem: Pick<OsdDisplayItem, "preview">,
    position: number,
    displaySize: OsdDisplaySize,
    cursorY: number,
): number {
    const preview = displayItem.preview || "";
    const elementWidth = typeof preview === "string" ? codePointWidth(preview) : preview.length;
    const maxX = Math.max(0, displaySize.x - elementWidth);
    const maxY = Math.max(0, displaySize.y - 1);
    const row = Math.min(Math.max(cursorY, 0), maxY);

    const rawX = position - row * displaySize.x;
    const x = Math.min(Math.max(rawX, 0), maxX);

    return row * displaySize.x + x;
}

/**
 * Clamp the position of a string-array OSD element to screen bounds.
 * @param position - The proposed grid index.
 * @param cursorX - The column the user cursor is pointing to.
 * @returns The clamped position grid index or null if invalid.
 */
export function clampStringArrayPreviewPosition(
    position: number,
    displaySize: OsdDisplaySize,
    cursorX: number,
    limits: PreviewLimits,
): number | null {
    const selectedPositionX = position % displaySize.x;
    let selectedPositionY = Math.trunc(position / displaySize.x);

    if (position < 0) {
        return null;
    }
    if (selectedPositionX > cursorX) {
        position += displaySize.x - selectedPositionX;
        selectedPositionY++;
    } else if (selectedPositionX + limits.maxX > displaySize.x) {
        position -= selectedPositionX + limits.maxX - displaySize.x;
    }
    if (selectedPositionY < 0) {
        position += Math.abs(selectedPositionY) * displaySize.x;
    } else if (selectedPositionY + limits.maxY > displaySize.y) {
        position -= (selectedPositionY + limits.maxY - displaySize.y) * displaySize.x;
    }

    return position;
}

/**
 * Clamp the position of an object-array OSD element to screen bounds.
 * @param position - The proposed grid index.
 * @returns The clamped position grid index.
 */
export function clampObjectArrayPreviewPosition(
    position: number,
    displaySize: OsdDisplaySize,
    limits: PreviewLimits,
): number {
    const selectedPositionX = ((position % displaySize.x) + displaySize.x) % displaySize.x;
    const selectedPositionY = Math.floor(position / displaySize.x);

    if (selectedPositionX + limits.minX < 0) {
        position += Math.abs(selectedPositionX + limits.minX);
    } else if (limits.maxX > 0 && selectedPositionX + limits.maxX >= displaySize.x) {
        position -= selectedPositionX + limits.maxX + 1 - displaySize.x;
    }
    if (selectedPositionY + limits.minY < 0) {
        position += Math.abs(selectedPositionY + limits.minY) * displaySize.x;
    } else if (limits.maxY > 0 && selectedPositionY + limits.maxY >= displaySize.y) {
        position -= (selectedPositionY + limits.maxY - displaySize.y + 1) * displaySize.x;
    }

    if (position < 0) {
        // The anchor of an element whose cells all sit below it (positive minY) may
        // still land above row 0 after clamping, but positions pack into unsigned
        // x/y for MSP (see stores/osd.js pack.position): settle on row 0, keeping
        // the column instead of jumping to the top-left corner.
        position = ((position % displaySize.x) + displaySize.x) % displaySize.x;
    }

    return position;
}

/**
 * Clamp the position of any array OSD element (object array or string array) to screen bounds.
 * @param position - The proposed grid index.
 * @param cursorX - The column the user cursor is pointing to.
 * @returns The clamped position grid index or null if invalid.
 */
export function clampArrayPreviewPosition(
    displayItem: Pick<OsdDisplayItem, "preview">,
    position: number,
    displaySize: OsdDisplaySize,
    cursorX: number,
): number | null {
    const limits = searchLimitsElement(displayItem.preview);
    if (isTextPreview(displayItem.preview)) {
        return clampStringArrayPreviewPosition(position, displaySize, cursorX, limits);
    }
    return clampObjectArrayPreviewPosition(position, displaySize, limits);
}

/** Use the same anchor for the drag ghost and the drop. */
export function previewDropAnchor(
    field: PositionedItem & Pick<OsdDisplayItem, "ignoreSize">,
    cell: number,
    displaySize: OsdDisplaySize,
    drag: { grabbedCell: number; startIdx: number } | null,
): number | null {
    // At a screen edge, several anchors can give the same visible start.
    if (cell === drag?.grabbedCell) {
        return field.position;
    }

    let start: number | null = drag ? drag.startIdx + cell - drag.grabbedCell : cell;
    if (!field.ignoreSize) {
        start = Array.isArray(field.preview)
            ? clampArrayPreviewPosition(field, start, displaySize, cell % displaySize.x)
            : clampStringPreviewPosition(field, start, displaySize, Math.trunc(cell / displaySize.x));
    }
    if (start === null) {
        return null;
    }
    // Keep the stored anchor column when a vertical drag leaves the visible start column unchanged.
    if (drag && start % displaySize.x === drag.startIdx % displaySize.x) {
        const column = normalizeSelectedPosition(field.position, displaySize.total) % displaySize.x;
        return start - (start % displaySize.x) + column;
    }
    return previewAnchor(field, start, displaySize);
}
