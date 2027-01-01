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

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/js/gui_log", () => ({
    gui_log: vi.fn(),
}));

import { gui_log } from "../../src/js/gui_log";
import { logError } from "../../src/js/utils/logError";

describe("logError", () => {
    beforeEach(() => {
        vi.mocked(gui_log).mockClear();
    });

    it("escapes HTML in the error text", () => {
        logError("Failed", new Error("<b>x</b>"));
        expect(gui_log).toHaveBeenCalledWith("Failed: Error: &lt;b&gt;x&lt;/b&gt;");
    });

    it("logs plain error text unchanged", () => {
        logError("Failed", "timeout");
        expect(gui_log).toHaveBeenCalledWith("Failed: timeout");
    });
});
