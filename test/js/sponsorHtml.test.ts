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

import { sanitizeSponsorHtml } from "../../src/js/utils/sponsorHtml";

describe("sanitizeSponsorHtml", () => {
    it("keeps the sponsor tile markup", () => {
        const html =
            '<div style="text-align: center"><a href="https://analytics.betaflight.com/redir?dest=x" target="_blank">' +
            '<img src="https://build.betaflight.com/images/a/logo.svg" alt="A" class="img_sponsor invertable"></a></div>';

        expect(sanitizeSponsorHtml(html)).toBe(html);
    });

    it.each([
        '<img src="x" onerror="alert(1)">',
        "<script>alert(1)</script>",
        '<a href="javascript:alert(1)">x</a>',
        '<iframe src="https://example.com"></iframe>',
        "<svg><script>alert(1)</script></svg>",
    ])("removes script from %s", (html) => {
        const result = sanitizeSponsorHtml(html);

        expect(result).not.toMatch(/onerror|<script|javascript:|<iframe/i);
    });
});
