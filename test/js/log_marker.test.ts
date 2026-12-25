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
import { BLACKBOX_LOG_MARKER, startsWithBlackboxMarker } from "../../src/js/blackbox/log_marker";

const MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock";
const encoder = new TextEncoder();

describe("BLACKBOX_LOG_MARKER", () => {
    it("is the header line every blackbox log starts with", () => {
        expect(BLACKBOX_LOG_MARKER).toBe(MARKER);
    });
});

describe("startsWithBlackboxMarker", () => {
    it.each([
        ["exactly the marker", [MARKER]],
        ["the marker and a newline", [`${MARKER}\n`]],
        ["a full header", [`${MARKER}\nH Data version:2\nH I interval:1\n`]],
        ["the marker split across blob parts", [MARKER.slice(0, 7), MARKER.slice(7, 20), MARKER.slice(20)]],
        ["the marker followed by binary frames", [MARKER, new Uint8Array([0x0a, 0x49, 0xff, 0x00, 0x80, 0xc3])]],
    ])("accepts %s", async (_label, parts) => {
        await expect(startsWithBlackboxMarker(new Blob(parts as BlobPart[]))).resolves.toBe(true);
    });

    it("accepts a File as well as a Blob", async () => {
        const file = new File([`${MARKER}\n`], "LOG00001.BFL");

        await expect(startsWithBlackboxMarker(file)).resolves.toBe(true);
    });

    it.each([
        ["an empty file", [""]],
        ["the marker without its last character", [MARKER.slice(0, -1)]],
        ["only the first character", ["H"]],
        ["a UTF-8 byte order mark before the marker", [new Uint8Array([0xef, 0xbb, 0xbf]), MARKER]],
        ["a leading space", [` ${MARKER}`]],
        ["a leading newline", [`\n${MARKER}`]],
        ["a leading CR LF", [`\r\n${MARKER}`]],
        ["different case", [MARKER.toLowerCase()]],
        ["a different product", ["H Product:Some other recorder by Nicholas Sherlock\n"]],
        ["the marker later in the file", [`garbage\n${MARKER}\n`]],
        ["a NUL byte before the marker", [new Uint8Array([0x00]), MARKER]],
        ["a CLI dump", ["# diff all\n# version\n# Betaflight / STM32F405\n"]],
    ])("rejects %s", async (_label, parts) => {
        await expect(startsWithBlackboxMarker(new Blob(parts as BlobPart[]))).resolves.toBe(false);
    });

    it("rejects the marker encoded as UTF-16", async () => {
        const utf16 = new Uint8Array(MARKER.length * 2);
        for (let i = 0; i < MARKER.length; i++) {
            utf16[i * 2] = MARKER.charCodeAt(i);
        }

        await expect(startsWithBlackboxMarker(new Blob([utf16]))).resolves.toBe(false);
    });

    it("rejects a marker with one byte changed in the middle", async () => {
        const bytes = encoder.encode(`${MARKER}\n`);
        bytes[30] ^= 0x01;

        await expect(startsWithBlackboxMarker(new Blob([bytes]))).resolves.toBe(false);
    });

    it("rejects a prefix that only matches after invalid UTF-8 is replaced", async () => {
        const bytes = new Uint8Array([0xff, ...encoder.encode(MARKER)]);

        await expect(startsWithBlackboxMarker(new Blob([bytes]))).resolves.toBe(false);
    });
});
