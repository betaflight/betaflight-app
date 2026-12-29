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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { MspDataView } from "../../../../src/js/msp/mspBytes";
import { flushPromises, mount } from "@vue/test-utils";
import MSP from "../../../../src/js/msp";
import MSPCodes from "../../../../src/js/msp/MSPCodes";
import * as timers from "../../../../src/js/timers";
import { mspHelper } from "../../../../src/js/msp/MSPHelper";
import { useFlightControllerStore } from "../../../../src/stores/fc";
import { useAuxiliaryData } from "../../../../src/composables/auxiliary/useAuxiliaryData";

vi.mock("../../../../src/js/msp", () => ({ default: { promise: vi.fn(), send_message: vi.fn() } }));
vi.mock("../../../../src/js/msp/MSPHelper", () => ({ mspHelper: { loadModeCatalog: vi.fn() } }));
vi.mock("../../../../src/js/timers", () => ({ addInterval: vi.fn(), removeInterval: vi.fn() }));

type AuxiliaryData = ReturnType<typeof useAuxiliaryData>;

const LOAD_ORDER = [
    MSPCodes.MSP_MODE_RANGES,
    MSPCodes.MSP_MODE_RANGES_EXTRA,
    MSPCodes.MSP_RSSI_CONFIG,
    MSPCodes.MSP_RC,
    MSPCodes.MSP2_COMMON_SERIAL_CONFIG,
];

function mountData() {
    let data!: AuxiliaryData;
    const wrapper = mount(
        defineComponent({
            setup() {
                data = useAuxiliaryData();
                return () => null;
            },
        }),
    );
    return { wrapper, data };
}

describe("useAuxiliaryData", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
        setActivePinia(createPinia());
    });

    it("loads in the order the tab depends on, finishing with the serial config", async () => {
        const order: string[] = [];
        vi.mocked(MSP.promise).mockImplementation(async (code) => {
            order.push(String(code));
        });
        vi.mocked(mspHelper.loadModeCatalog).mockImplementation(async () => {
            order.push("catalog");
        });

        await mountData().data.loadAuxiliaryData();

        expect(order).toEqual(["catalog", ...LOAD_ORDER.map(String)]);
    });

    it("waits for the complete catalog before requesting any ranges", async () => {
        let reply!: () => void;
        vi.mocked(mspHelper.loadModeCatalog).mockImplementation(
            () => new Promise<void>((resolve) => (reply = resolve)),
        );
        let done = false;

        const loading = mountData()
            .data.loadAuxiliaryData()
            .then(() => {
                done = true;
            });
        await flushPromises();
        expect(done).toBe(false);
        expect(MSP.promise).not.toHaveBeenCalled();

        reply();
        await loading;
        expect(done).toBe(true);
    });

    it("stops at the first failed request", async () => {
        vi.mocked(MSP.promise).mockRejectedValueOnce(new Error("MSP timeout"));

        await expect(mountData().data.loadAuxiliaryData()).rejects.toThrow("MSP timeout");

        expect(MSP.promise).toHaveBeenCalledOnce();
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP_MODE_RANGES_EXTRA);
    });

    it("keeps the last complete ranges when the range-extra reply is truncated", async () => {
        const fcStore = useFlightControllerStore();
        const previousRange = { id: 13, auxChannelIndex: 1, range: { start: 1300, end: 1700 } };
        const previousExtra = { id: 13, modeLogic: 0, linkedTo: 0 };
        fcStore.modeRanges = [previousRange];
        fcStore.modeRangesExtra = [previousExtra];
        vi.mocked(MSP.promise).mockImplementation(async (code) => {
            if (code === MSPCodes.MSP_MODE_RANGES) {
                fcStore.modeRanges = [{ ...previousRange, id: 2 }];
            } else if (code === MSPCodes.MSP_MODE_RANGES_EXTRA) {
                fcStore.modeRangesExtra = [
                    { ...previousExtra, id: 2 },
                    { ...previousExtra, id: 0 },
                ];
            } else {
                return;
            }
            const data = new MspDataView(new ArrayBuffer(4));
            return { command: code, data, length: data.byteLength, crcError: false, unsupported: 0 };
        });

        await expect(mountData().data.loadAuxiliaryData()).rejects.toThrow("Invalid MSP_MODE_RANGES_EXTRA");
        expect(fcStore.modeRanges).toEqual([previousRange]);
        expect(fcStore.modeRangesExtra).toEqual([previousExtra]);
        expect(MSP.promise).not.toHaveBeenCalledWith(MSPCodes.MSP2_COMMON_SERIAL_CONFIG);
    });

    it("polls RC every 50 ms (to the caller's callback) and status every 250 ms, and removes both on unmount", () => {
        const onRcData = vi.fn();
        const { wrapper, data } = mountData();

        data.startPolling(onRcData);
        const [[rcName, rcTick, ...rcTiming], [statusName, statusTick, ...statusTiming]] = vi.mocked(timers.addInterval)
            .mock.calls;
        expect([rcTiming, statusTiming]).toEqual([
            [50, false],
            [250, true],
        ]);

        rcTick();
        statusTick();
        expect(MSP.send_message).toHaveBeenNthCalledWith(1, MSPCodes.MSP_RC, false, false, onRcData);
        expect(MSP.send_message).toHaveBeenNthCalledWith(2, MSPCodes.MSP_STATUS_EX);

        wrapper.unmount();
        expect(
            vi
                .mocked(timers.removeInterval)
                .mock.calls.map(([name]) => name)
                .sort(),
        ).toEqual([rcName, statusName].sort());
    });
});
