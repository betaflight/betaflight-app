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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import MSP from "../../../src/js/msp";
import { serial } from "../../../src/js/serial";
import MSPCodes from "../../../src/js/msp/MSPCodes";
import MspHelper from "../../../src/js/msp/MSPHelper";
import { MspBuffer } from "../../../src/js/msp/mspBytes";
import { MspCancelledError, MspCrcError, MspError } from "../../../src/js/msp/mspErrors";
import { useFlightControllerStore } from "../../../src/stores/fc";

const BOX_IDS = MSPCodes.MSP_BOXIDS;
const BOX_NAMES = MSPCodes.MSP_BOXNAMES;
const names = Array.from({ length: 67 }, (_, index) => `TEST MODE ${index}`);
const ids = names.map((_, index) => (index * 13) % 251);

function reply(code: number, payload: number[] = [], kind = ">", corrupt = false) {
    const length = payload.length;
    const header = length >= 255 ? [255, code, length & 0xff, length >> 8] : [length, code];
    const bytes = [...header, ...payload];
    const checksum = bytes.reduce((xor, byte) => xor ^ byte, corrupt ? 0xff : 0);
    MSP.read(Uint8Array.of(0x24, 0x4d, kind.charCodeAt(0), ...bytes, checksum));
}

function namesPayload(pageNames: string[]) {
    return Array.from(pageNames, (name) => Array.from(`${name};`, (char) => char.charCodeAt(0))).flat();
}

describe("MSP mode catalog", () => {
    let store: ReturnType<typeof useFlightControllerStore>;
    let helper: MspHelper;
    let requests: [number, number[]][];
    let answer: (code: number, payload: number[]) => void;
    let count: number;

    beforeEach(() => {
        setActivePinia(createPinia());
        store = useFlightControllerStore();
        store.config.apiVersion = "1.49.0";
        helper = new MspHelper();
        MSP.clearListeners();
        MSP.listen(helper.process_data.bind(helper));
        (serial as unknown as { _protocol: object })._protocol = {
            connected: true,
            shouldBypassCrc: () => false,
        };
        count = names.length;
        requests = [];
        answer = (code, [page = 0]) => {
            const start = page * 32;
            const end = Math.min(start + 32, count);
            reply(code, code === BOX_IDS ? ids.slice(start, end) : namesPayload(names.slice(start, end)));
        };
        vi.spyOn(serial, "send").mockImplementation(async (buffer) => {
            const frame = new Uint8Array(buffer);
            const code = frame[4];
            const payload = Array.from(frame.slice(5, -1));
            requests.push([code, payload]);
            queueMicrotask(() => answer(code, payload));
            return { bytesSent: buffer.byteLength };
        });
    });

    afterEach(() => {
        MSP.disconnect_cleanup();
        MSP.clearListeners();
        vi.restoreAllMocks();
    });

    it("pairs three pages in wire order and replaces the catalog on reload and reconnect", async () => {
        await Promise.all([helper.loadModeCatalog(), helper.loadModeCatalog()]);

        expect(requests).toEqual([
            [BOX_IDS, []],
            [BOX_NAMES, []],
            [BOX_IDS, [1]],
            [BOX_NAMES, [1]],
            [BOX_IDS, [2]],
            [BOX_NAMES, [2]],
        ]);
        expect(store.auxConfig).toEqual(names);
        expect(store.auxConfigIds).toEqual(ids);

        reply(BOX_IDS, ids.slice(0, 32));
        reply(BOX_NAMES, namesPayload(names.slice(0, 32)));
        expect(store.auxConfig).toEqual(names);
        expect(store.auxConfigIds).toEqual(ids);

        await helper.loadModeCatalog();
        expect(store.auxConfig).toEqual(names);
        expect(store.auxConfigIds).toEqual(ids);

        store.resetState();
        store.config.apiVersion = "1.49.0";
        count = 12;
        await helper.loadModeCatalog();
        expect(store.auxConfig).toEqual(names.slice(0, count));
        expect(store.auxConfigIds).toEqual(ids.slice(0, count));
    });

    it.each([
        ["1.44.0", 31, []],
        ["1.49.0", 32, [[BOX_IDS, [1]]]],
    ])("uses the correct last request for API %s with %s boxes", async (version, modeCount, tail) => {
        store.config.apiVersion = version;
        count = modeCount;

        await helper.loadModeCatalog();

        expect(requests).toEqual([[BOX_IDS, []], [BOX_NAMES, []], ...tail]);
        expect(store.auxConfigIds).toEqual(ids.slice(0, count));
        expect(store.auxConfig).toEqual(names.slice(0, count));
    });

    it("starts a fresh catalog immediately after a tab switch clears the pending request", async () => {
        const cancelled = expect(helper.loadModeCatalog()).rejects.toBeInstanceOf(MspCancelledError);
        MSP.callbacks_cleanup();

        await helper.loadModeCatalog();
        await cancelled;
        expect(store.auxConfig).toEqual(names);
        expect(store.auxConfigIds).toEqual(ids);
    });

    it.each([
        ["a delayed page-zero reply", namesPayload(names.slice(0, 32))],
        ["an incomplete names reply", namesPayload(names.slice(32, 64)).slice(0, -1)],
    ])("retries the page once after %s", async (_description, invalidNames) => {
        const respond = answer;
        let first = true;
        answer = (code, payload) => {
            if (first && code === BOX_NAMES && payload[0] === 1) {
                first = false;
                reply(code, invalidNames);
            } else {
                respond(code, payload);
            }
        };

        await helper.loadModeCatalog();

        expect(requests.filter(([code, payload]) => code === BOX_NAMES && payload[0] === 1)).toHaveLength(2);
        expect(store.auxConfig).toEqual(names);
        expect(store.auxConfigIds).toEqual(ids);
    });

    it.each([
        "duplicate ID within the page",
        "duplicate ID from an earlier page",
        "mismatched names",
        "incomplete names",
        "unsupported",
        "CRC",
        "disconnect",
    ])("never publishes a partial catalog after %s", async (failure) => {
        store.auxConfig = ["PREVIOUS"];
        store.auxConfigIds = [17];
        const respond = answer;
        answer = (code, payload) => {
            if (payload[0] !== 1) {
                respond(code, payload);
            } else if (failure === "CRC") {
                reply(code, [], ">", true);
            } else if (failure === "unsupported") {
                reply(code, [], "!");
            } else if (failure === "disconnect") {
                MSP.disconnect_cleanup();
            } else if (failure === "duplicate ID within the page" && code === BOX_IDS) {
                reply(code, [ids[33], ...ids.slice(33, 64)]);
            } else if (failure === "duplicate ID from an earlier page" && code === BOX_IDS) {
                reply(code, [ids[0], ...ids.slice(33, 64)]);
            } else if (failure === "mismatched names" && code === BOX_NAMES) {
                reply(code, namesPayload(["SHORT"]));
            } else if (failure === "incomplete names" && code === BOX_NAMES) {
                reply(code, namesPayload(names.slice(32, 64)).slice(0, -1));
            } else {
                respond(code, payload);
            }
        };

        const errorType = failure === "CRC" ? MspCrcError : failure === "disconnect" ? MspCancelledError : Error;
        await expect(helper.loadModeCatalog()).rejects.toBeInstanceOf(errorType);
        if (failure === "incomplete names") {
            expect(requests.filter(([code, payload]) => code === BOX_NAMES && payload[0] === 1)).toHaveLength(2);
        }
        expect(store.auxConfig).toEqual(["PREVIOUS"]);
        expect(store.auxConfigIds).toEqual([17]);
    });

    it("sends mode range and link bytes in slot order and stops on rejection or cancellation", async () => {
        const slots = {
            modeRanges: [
                { id: 0, auxChannelIndex: 1, range: { start: 1700, end: 2100 } },
                { id: 13, auxChannelIndex: 0, range: { start: 900, end: 900 } },
                { id: 1, auxChannelIndex: 2, range: { start: 1300, end: 1700 } },
            ],
            modeRangesExtra: [
                { id: 0, modeLogic: 0, linkedTo: 0 },
                { id: 13, modeLogic: 1, linkedTo: 2 },
                { id: 1, modeLogic: 0, linkedTo: 0 },
            ],
        };
        const frames = [
            [MSPCodes.MSP_SET_MODE_RANGE, [0, 0, 1, 32, 48, 0, 0]],
            [MSPCodes.MSP_SET_MODE_RANGE, [1, 13, 0, 0, 0, 1, 2]],
            [MSPCodes.MSP_SET_MODE_RANGE, [2, 1, 2, 16, 32, 0, 0]],
        ];

        answer = (code) => reply(code);
        await helper.sendModeRanges(slots);
        expect(requests).toEqual(frames);

        requests = [];
        answer = (code, [slot]) => reply(code, [], slot === 1 ? "!" : ">");
        await expect(helper.sendModeRanges(slots)).rejects.toBeInstanceOf(MspError);
        expect(requests).toEqual(frames.slice(0, 2));

        requests = [];
        answer = (code, [slot]) => {
            reply(code);
            if (slot === 1) {
                MSP.callbacks_cleanup();
            }
        };
        await expect(helper.sendModeRanges(slots)).rejects.toBeInstanceOf(MspCancelledError);
        expect(requests).toEqual(frames.slice(0, 2));
    });

    it("keeps extended status flags at their box indexes and clears flags missing from the next status", () => {
        const status = (flags: number[]) =>
            new MspBuffer()
                .push16(100)
                .push16(0)
                .push16(0)
                .push32(0x80000001)
                .push8(0)
                .push16(0)
                .push8(3)
                .push8(0)
                .push8(0x80 | flags.length)
                .concat(flags, [5, 4, 0, 0, 0, 0, 24, 0, 4, 3, 1]);

        reply(MSPCodes.MSP_STATUS_EX, status([0b10, 0, 0, 0, 0b1]));

        expect([0, 31, 32, 33, 64, 65].map((index) => store.isModeActive(index))).toEqual([
            true,
            true,
            false,
            true,
            true,
            false,
        ]);
        expect(store.config.armingDisableFlags).toBe(4);
        expect(store.config.batteryProfile).toBe(1);

        reply(MSPCodes.MSP_STATUS_EX, status([]));
        expect(store.isModeActive(33)).toBe(false);
        expect(store.isModeActive(64)).toBe(false);
    });
});
