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
 * but WITHOUT ANY WARRANTY;
 * without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 *
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public
 * License along with this software.
 *
 * If not, see <http://www.gnu.org/licenses/>.
 */

import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OSD } from "../../../src/components/tabs/osd/osd";
import defaultFont from "../../../resources/osd/2/default.mcm?raw";
import { FONT } from "../../../src/js/utils/osdFont";
import MSPCodes from "../../../src/js/msp/MSPCodes";
import VirtualFC from "../../../src/js/VirtualFC";
import { useConnectionStore } from "../../../src/stores/connection";
import { useFlightControllerStore } from "../../../src/stores/fc";
import { isTextPreview, useOsdStore } from "../../../src/stores/osd";

const { promise } = vi.hoisted(() => ({ promise: vi.fn() }));
vi.mock("../../../src/js/msp", () => ({ default: { promise } }));

const ALIGNMENT_SETTING = "osd_alignments";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function reply(text = "", unsupported = 0) {
    const bytes = encoder.encode(text);
    return {
        command: 0,
        data: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        length: bytes.byteLength,
        crcError: false,
        unsupported,
    };
}

function mockAlignmentSetting(value: string | null, refuseWrite = false) {
    promise.mockImplementation((code, payload = []) => {
        if (code === MSPCodes.MSP2_CLI_SETTING) {
            const request = decoder.decode(Uint8Array.from(payload));
            if (request === ALIGNMENT_SETTING) {
                return Promise.resolve(value === null ? reply("", 1) : reply(`${ALIGNMENT_SETTING} = ${value}`));
            }
            if (request.startsWith(`${ALIGNMENT_SETTING} = `)) {
                return Promise.resolve(refuseWrite ? reply("", 1) : reply(request));
            }
        }
        return Promise.resolve(reply());
    });
}

function settingRequests() {
    return promise.mock.calls.flatMap(([code, payload]) =>
        code === MSPCodes.MSP2_CLI_SETTING ? [decoder.decode(Uint8Array.from(payload ?? []))] : [],
    );
}

describe("OSD alignment setting persistence", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        promise.mockReset();
        setActivePinia(createPinia());
        VirtualFC.setVirtualConfig();
        const fcStore = useFlightControllerStore();
        fcStore.config.apiVersion = "1.48.0";
        useConnectionStore().virtualMode = false;
        OSD.initData();
        OSD.loadDisplayFields();
        OSD.chooseFields();
        VirtualFC.setupVirtualOSD();
        if (!OSD.virtualMode) {
            throw new Error("Virtual OSD state was not initialized");
        }
        OSD.virtualMode.itemPositions = Array(OSD.constants.DISPLAY_FIELDS.length).fill(0);
        vi.spyOn(OSD.msp, "decode").mockImplementation(() => OSD.msp.decodeVirtual());
        FONT.initData();
        FONT.parseMCMFontFile(defaultFont);
        mockAlignmentSetting("0,0,0,0,0,0,0,0");
    });

    it("leaves alignments absent and sends no write when firmware does not support the setting", async () => {
        mockAlignmentSetting(null);
        const store = useOsdStore();

        await store.fetchOsdConfig();
        expect(store.displayItems.every((item) => item.alignment === undefined)).toBe(true);
        expect(settingRequests()).toEqual([ALIGNMENT_SETTING]);

        await store.saveAllConfig();

        expect(settingRequests()).toEqual([ALIGNMENT_SETTING]);
    });

    it("applies the setting only to editable text items", async () => {
        mockAlignmentSetting(Array(8).fill(0xaaaaaaaa).join(","));
        const store = useOsdStore();

        await store.fetchOsdConfig();

        const textItems = store.displayItems.filter((item) => {
            const field = OSD.constants.DISPLAY_FIELDS[item.index];
            return (
                field &&
                isTextPreview(item.preview) &&
                !field.name.startsWith("SYS_") &&
                field !== OSD.ALL_DISPLAY_FIELDS.CROSSHAIRS &&
                field !== OSD.ALL_DISPLAY_FIELDS.OSD_UP_DOWN_REFERENCE
            );
        });
        expect(textItems.length).toBeGreaterThan(0);
        expect(textItems.every((item) => item.alignment === "right")).toBe(true);

        const systemItems = store.displayItems.filter((item) =>
            OSD.constants.DISPLAY_FIELDS[item.index]?.name.startsWith("SYS_"),
        );
        expect(systemItems.length).toBeGreaterThan(0);
        expect(systemItems.every((item) => item.alignment === undefined)).toBe(true);
        for (const field of [OSD.ALL_DISPLAY_FIELDS.CROSSHAIRS, OSD.ALL_DISPLAY_FIELDS.OSD_UP_DOWN_REFERENCE]) {
            const item = store.displayItems.find((candidate) => candidate.name === field.name);
            expect(item).toBeDefined();
            expect(item?.alignment).toBeUndefined();
        }
    });

    it("writes the unsigned changed word before EEPROM and preserves the other words", async () => {
        mockAlignmentSetting("0,1,2,3,4,5,6,7");
        const store = useOsdStore();
        await store.fetchOsdConfig();

        const altitude = store.displayItems.find((item) => item.name === "ALTITUDE");
        if (!altitude) {
            throw new Error("ALTITUDE display item was not decoded");
        }
        expect(altitude.index).toBe(15);
        altitude.alignment = "right";
        expect(store.dirty).toBe(true);

        await store.saveAllConfig();

        const expectedWrite = `${ALIGNMENT_SETTING} = 2147483648,1,2,3,4,5,6,7`;
        expect(settingRequests()).toEqual([ALIGNMENT_SETTING, expectedWrite]);
        const writeIndex = promise.mock.calls.findIndex(
            ([code, payload]) =>
                code === MSPCodes.MSP2_CLI_SETTING &&
                decoder.decode(Uint8Array.from(payload ?? [])).startsWith(`${ALIGNMENT_SETTING} = `),
        );
        const eepromIndex = promise.mock.calls.findIndex(([code]) => code === MSPCodes.MSP_EEPROM_WRITE);
        expect(writeIndex).toBeGreaterThanOrEqual(0);
        expect(eepromIndex).toBeGreaterThan(writeIndex);
        expect(store.dirty).toBe(false);
    });

    it("keeps the config dirty and skips EEPROM when the setting write is unsupported", async () => {
        mockAlignmentSetting("0,0,0,0,0,0,0,0", true);
        const store = useOsdStore();
        await store.fetchOsdConfig();

        const altitude = store.displayItems.find((item) => item.name === "ALTITUDE");
        if (!altitude) {
            throw new Error("ALTITUDE display item was not decoded");
        }
        altitude.alignment = "right";
        expect(store.dirty).toBe(true);

        await expect(store.saveAllConfig()).rejects.toThrow(/refused osd_alignments = /);

        expect(promise.mock.calls.some(([code]) => code === MSPCodes.MSP_EEPROM_WRITE)).toBe(false);
        expect(store.dirty).toBe(true);
    });
});
