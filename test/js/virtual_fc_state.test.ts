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
import VirtualFC from "../../src/js/VirtualFC";
import { useFlightControllerStore } from "../../src/stores/fc";
import { mspHelper } from "../../src/js/msp/MSPHelper";
import { OSD } from "../../src/components/tabs/osd/osd";
import { serial } from "../../src/js/serial";
import { useConnectionStore } from "../../src/stores/connection";
import { useOsdStore } from "../../src/stores/osd";
import { previewStart } from "../../src/composables/useOsdPreview";
import { FONT, SYM } from "../../src/js/utils/osdFont";
import defaultFont from "../../resources/osd/2/default.mcm?raw";

describe("the virtual FC reports what a real one does", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        VirtualFC.setVirtualConfig();
    });

    it("seeds OSD timers and parameters with every field the decoder produces", () => {
        OSD.initData();
        OSD.loadDisplayFields();
        OSD.chooseFields();
        VirtualFC.setupVirtualOSD();
        OSD.msp.decodeVirtual();

        expect(OSD.data.timers).toHaveLength(3);
        for (const [index, timer] of OSD.data.timers.entries()) {
            expect(timer).toEqual({ index, src: 0, precision: 0, alarm: 0 });
        }
        expect(OSD.data.parameters?.overlayRadioMode).toBe(0);
    });

    it("reloads the saved HD anchor and layout only for the current virtual connection", async ({ onTestFinished }) => {
        const connectionStore = useConnectionStore();
        connectionStore.virtualMode = true;
        const previousFont = FONT.data;
        onTestFinished(async () => {
            await serial.disconnect();
            connectionStore.virtualMode = false;
            FONT.data = previousFont;
        });
        expect(
            await serial.connect({
                type: "virtual",
                apiVersion: connectionStore.virtualApiVersion,
            }),
        ).toBe(true);
        expect(serial.protocol).toBe("virtual");

        FONT.initData();
        FONT.parseMCMFontFile(defaultFont);
        const store = useOsdStore();
        await store.fetchOsdConfig();
        store.videoSystem = OSD.constants.VIDEO_TYPES.indexOf("HD");
        store.unitMode = OSD.constants.UNIT_TYPES.indexOf("IMPERIAL");
        store.updateDisplaySize();
        const field = store.displayItems.find((item) => item.name === "ALTITUDE")!;
        field.isVisible[0] = true;
        field.alignment = "right";
        field.position = 2 * 53 + 51;
        field.variant = 1;
        store.syncToLegacy();
        await store.saveAllConfig();
        expect(store.dirty).toBe(false);

        field.alignment = "center";
        field.position = 12;
        store.unitMode = OSD.constants.UNIT_TYPES.indexOf("METRIC");
        store.syncToLegacy();
        await store.fetchOsdConfig();
        const saved = store.displayItems[field.index];
        expect(saved.isVisible[0]).toBe(true);
        expect(saved.alignment).toBe("right");
        expect(saved.position).toBe(2 * 53 + 51);
        expect(saved.preview).toEqual(expect.stringContaining(FONT.symbol(SYM.FEET)));
        expect(previewStart(saved, store.displaySize)).toBe(2 * 53 + 47);

        VirtualFC.setVirtualConfig();
        await store.fetchOsdConfig();
        const fresh = store.displayItems[field.index];
        expect(fresh.alignment).toBe("left");
        expect(fresh.isVisible[0]).toBe(false);
        expect(fresh.preview).toEqual(expect.stringContaining(FONT.symbol(SYM.METRE)));
    });

    it("gives serial port baud rates as the names MSP decodes them to", () => {
        const known = new Set(mspHelper.BAUD_RATES);

        for (const port of useFlightControllerStore().serialConfig.ports) {
            for (const baud of [
                port.msp_baudrate,
                port.gps_baudrate,
                port.telemetry_baudrate,
                port.blackbox_baudrate,
            ]) {
                expect(known.has(baud)).toBe(true);
            }
        }
    });

    it("keeps the fields it does not override", () => {
        const fcStore = useFlightControllerStore();

        expect(fcStore.motorConfig.motor_kv).toBe(0);
        expect(fcStore.analogData.last_received_timestamp).toBe(0);
        expect(fcStore.sdcard.filesystemLastError).toBe(0);
        expect(fcStore.sensorConfigActive.pitot_hardware).toBe(0);
    });
});
