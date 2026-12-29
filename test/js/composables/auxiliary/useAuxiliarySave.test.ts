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
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";
import MSP from "../../../../src/js/msp";
import MSPCodes from "../../../../src/js/msp/MSPCodes";
import { MspDataView } from "../../../../src/js/msp/mspBytes";
import { MspCancelledError, MspError } from "../../../../src/js/msp/mspErrors";
import { mspHelper } from "../../../../src/js/msp/MSPHelper";
import { gui_log } from "../../../../src/js/gui_log";
import { useFlightControllerStore } from "../../../../src/stores/fc";
import { useAuxiliarySave } from "../../../../src/composables/auxiliary/useAuxiliarySave";
import type { Mode } from "../../../../src/js/utils/modeRanges";

const saveToEeprom = vi.fn();
const openInfo = vi.fn();

vi.mock("../../../../src/js/msp", () => ({ default: { callbacks: [], promise: vi.fn() } }));
vi.mock("../../../../src/js/msp/MSPHelper", () => ({ mspHelper: { sendModeRanges: vi.fn() } }));
vi.mock("../../../../src/composables/useReboot", () => ({ useReboot: () => ({ saveToEeprom }) }));
vi.mock("../../../../src/composables/useDialog", () => ({ useDialog: () => ({ openInfo }) }));
vi.mock("../../../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../../../src/js/localization", () => ({
    i18n: {
        getMessage: (key: string, params?: Record<string, string | number>) =>
            params ? `${key}:${Object.values(params).join(",")}` : key,
    },
}));

const ARM: Mode = { id: 0, entries: [{ kind: "range", auxChannelIndex: 1, modeLogic: 0, sliderRange: [1700, 2100] }] };

describe("useAuxiliarySave", () => {
    let fcStore: ReturnType<typeof useFlightControllerStore>;
    let takeSnapshot: ReturnType<typeof vi.fn<() => string>>;
    let markClean: ReturnType<typeof vi.fn<(snapshot?: string) => void>>;

    beforeEach(() => {
        // reset, not clear: a failure stubbed in one test must not leak into the next
        vi.resetAllMocks();
        setActivePinia(createPinia());
        fcStore = useFlightControllerStore();
        takeSnapshot = vi.fn(() => "snapshot-before-send");
        markClean = vi.fn();
    });

    const save = (modes: Mode[], required = 1) =>
        useAuxiliarySave(modes, ref(required), { takeSnapshot, markClean }).saveModes();

    it("updates the store when the slots are accepted, then persists and moves the baseline", async () => {
        const payload = {
            modeRanges: [{ id: 0, auxChannelIndex: 1, range: { start: 1700, end: 2100 } }],
            modeRangesExtra: [{ id: 0, modeLogic: 0, linkedTo: 0 }],
        };
        vi.mocked(mspHelper.sendModeRanges).mockImplementation(async () => {
            expect(fcStore.modeRanges).toEqual([]);
            expect(fcStore.modeRangesExtra).toEqual([]);
            expect(saveToEeprom).not.toHaveBeenCalled();
        });

        await save([ARM]);

        expect(mspHelper.sendModeRanges).toHaveBeenCalledExactlyOnceWith(payload);
        expect(fcStore.modeRanges).toEqual(payload.modeRanges);
        expect(fcStore.modeRangesExtra).toEqual(payload.modeRangesExtra);
        expect(saveToEeprom).toHaveBeenCalledOnce();
        expect(markClean).toHaveBeenCalledExactlyOnceWith("snapshot-before-send");
    });

    it("takes the dirty snapshot before the write, so an edit made in flight stays dirty", async () => {
        vi.mocked(mspHelper.sendModeRanges).mockImplementation(async () => {
            takeSnapshot.mockReturnValue("edited-while-saving");
        });

        await save([ARM]);

        expect(markClean).toHaveBeenCalledExactlyOnceWith("snapshot-before-send");
    });

    it("pads the payload to the slot count the FC reported", async () => {
        await save([ARM], 3);

        expect(fcStore.modeRanges).toHaveLength(3);
        expect(fcStore.modeRangesExtra).toHaveLength(3);
        expect(fcStore.modeRanges[2]).toEqual({ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } });
    });

    it("writes ranges and links by permanent ID while keeping unlisted slots in place", async () => {
        const hidden = { id: 87, auxChannelIndex: 3, range: { start: 1300, end: 1300 } };
        const hiddenExtra = { id: 87, modeLogic: 1, linkedTo: 0 };
        fcStore.modeRanges = [{ id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } }, hidden];
        fcStore.modeRangesExtra = [{ id: 0, modeLogic: 0, linkedTo: 0 }, hiddenExtra];
        const modes: Mode[] = [
            ARM,
            { id: 91, entries: [{ kind: "range", auxChannelIndex: 2, modeLogic: 0, sliderRange: [1450, 1750] }] },
            { id: 104, entries: [{ kind: "link", modeLogic: 1, linkedTo: 91 }] },
        ];

        expect(await save(modes, 4)).toBe(true);
        expect(fcStore.modeRanges.map(({ id }) => id)).toEqual([0, 87, 91, 104]);
        expect(fcStore.modeRanges[1]).toEqual(hidden);
        expect(fcStore.modeRangesExtra[1]).toEqual(hiddenExtra);
        expect(fcStore.modeRangesExtra[3]).toEqual({ id: 104, modeLogic: 1, linkedTo: 91 });
        expect(saveToEeprom).toHaveBeenCalledOnce();
    });

    it("never writes when the tab's data did not finish loading", async () => {
        const { saveModes } = useAuxiliarySave([ARM], ref(undefined), { takeSnapshot, markClean });

        expect(await saveModes()).toBe(false);
        expect(mspHelper.sendModeRanges).not.toHaveBeenCalled();
        expect(saveToEeprom).not.toHaveBeenCalled();
    });

    it("names both modes in a chained link before writing any slots", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        fcStore.auxConfig = ["ARM", "ANGLE", "HORIZON", "BEEPER"];
        fcStore.auxConfigIds = [0, 1, 2, 13];
        const blank = { id: 0, auxChannelIndex: 0, range: { start: 900, end: 900 } };
        fcStore.modeRanges = [
            blank,
            { id: 1, auxChannelIndex: 1, range: { start: 1300, end: 1700 } },
            { ...blank, id: 2 },
        ];
        fcStore.modeRangesExtra = [
            { id: 0, modeLogic: 0, linkedTo: 0 },
            { id: 1, modeLogic: 0, linkedTo: 0 },
            { id: 2, modeLogic: 0, linkedTo: 1 },
        ];
        const modes: Mode[] = [
            { id: 0, entries: [] },
            { id: 1, entries: [{ kind: "range", auxChannelIndex: 1, modeLogic: 0, sliderRange: [1300, 1700] }] },
            { id: 2, entries: [{ kind: "link", modeLogic: 0, linkedTo: 1 }] },
            { id: 13, entries: [{ kind: "link", modeLogic: 0, linkedTo: 2 }] },
        ];

        expect(await save(modes, 3)).toBe(false);
        expect(gui_log).toHaveBeenCalledExactlyOnceWith("auxiliaryChainedLinks:BEEPER,HORIZON");
        expect(mspHelper.sendModeRanges).not.toHaveBeenCalled();
        expect(saveToEeprom).not.toHaveBeenCalled();
        expect(fcStore.modeRangesExtra.map(({ id }) => id)).toEqual([0, 1, 2]);
    });

    it("refuses an edit that would exceed the independent activation range slot count", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});

        expect(await save([ARM, { ...ARM, id: 91 }], 1)).toBe(false);
        expect(gui_log).toHaveBeenCalledExactlyOnceWith("auxiliarySlotLimit:1");
        expect(mspHelper.sendModeRanges).not.toHaveBeenCalled();
        expect(saveToEeprom).not.toHaveBeenCalled();
    });

    it("reads back the accepted slots after a rejection and keeps the user's edits dirty", async () => {
        const original = { id: 0, auxChannelIndex: 0, range: { start: 1400, end: 1600 } };
        const unchanged = { id: 13, auxChannelIndex: 2, range: { start: 1300, end: 1700 } };
        const accepted = { id: 0, auxChannelIndex: 1, range: { start: 1700, end: 2100 } };
        fcStore.modeRanges = [original, unchanged];
        const actualExtra = [
            { id: 0, modeLogic: 0, linkedTo: 0 },
            { id: 13, modeLogic: 0, linkedTo: 0 },
        ];
        fcStore.modeRangesExtra = [{ ...actualExtra[0], modeLogic: 1 }, actualExtra[1]];
        const modes: Mode[] = [
            ARM,
            { id: 13, entries: [{ kind: "range", auxChannelIndex: 3, modeLogic: 1, sliderRange: [1500, 1900] }] },
        ];
        vi.mocked(mspHelper.sendModeRanges).mockRejectedValueOnce(
            new MspError("Mode range slot 1 was rejected", MSPCodes.MSP_SET_MODE_RANGE),
        );
        vi.mocked(MSP.promise).mockImplementation(async (command) => {
            if (command === MSPCodes.MSP_MODE_RANGES) {
                fcStore.modeRanges = [accepted, unchanged];
            } else if (command === MSPCodes.MSP_MODE_RANGES_EXTRA) {
                fcStore.modeRangesExtra = actualExtra;
            }
            const length = command === MSPCodes.MSP_MODE_RANGES ? 8 : 7;
            return {
                command: command!,
                data: new MspDataView(new ArrayBuffer(length)),
                length,
                crcError: false,
                unsupported: 0,
            };
        });
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { saveModes, isSaving } = useAuxiliarySave(modes, ref(2), { takeSnapshot, markClean });

        expect(await saveModes()).toBe(false);

        expect(vi.mocked(MSP.promise).mock.calls).toEqual([
            [MSPCodes.MSP_MODE_RANGES],
            [MSPCodes.MSP_MODE_RANGES_EXTRA],
        ]);
        expect(fcStore.modeRanges).toEqual([accepted, unchanged]);
        expect(fcStore.modeRangesExtra).toEqual(actualExtra);
        expect(modes[1].entries).toEqual([
            { kind: "range", auxChannelIndex: 3, modeLogic: 1, sliderRange: [1500, 1900] },
        ]);
        expect(saveToEeprom).not.toHaveBeenCalled();
        expect(markClean).not.toHaveBeenCalled();
        expect(isSaving.value).toBe(false);
    });

    it("does not read back slots when the write was cancelled by a disconnect", async () => {
        vi.mocked(mspHelper.sendModeRanges).mockRejectedValueOnce(
            new MspCancelledError("Disconnected", MSPCodes.MSP_SET_MODE_RANGE, "disconnected"),
        );

        expect(await save([ARM])).toBe(false);
        expect(MSP.promise).not.toHaveBeenCalled();
        expect(saveToEeprom).not.toHaveBeenCalled();
        expect(markClean).not.toHaveBeenCalled();
    });

    it("leaves the baseline alone when the EEPROM write fails", async () => {
        saveToEeprom.mockRejectedValueOnce(new Error("EEPROM"));
        vi.spyOn(console, "error").mockImplementation(() => {});

        await save([ARM]);

        expect(markClean).not.toHaveBeenCalled();
    });

    it("refuses to send anything while a range is still on Auto, naming the modes", async () => {
        fcStore.auxConfig = ["ARM", "ANGLE", "BEEPER"];
        fcStore.auxConfigIds = [0, 1, 13];
        const auto: Mode = {
            id: 1,
            entries: [{ kind: "range", auxChannelIndex: -1, modeLogic: 0, sliderRange: [1300, 1700] }],
        };
        const { saveModes, isSaving } = useAuxiliarySave([ARM, auto], ref(2), { takeSnapshot, markClean });

        expect(await saveModes()).toBe(false);

        expect(openInfo).toHaveBeenCalledExactlyOnceWith("warningTitle", "auxiliaryChannelRequired:ANGLE");
        expect(mspHelper.sendModeRanges).not.toHaveBeenCalled();
        expect(saveToEeprom).not.toHaveBeenCalled();
        expect(markClean).not.toHaveBeenCalled();
        expect(fcStore.modeRanges).toEqual([]);
        expect(isSaving.value).toBe(false);
    });

    it("names a blocked mode as the tab labels it", async () => {
        fcStore.auxConfig = ["CAMERA CONTROL 1"];
        fcStore.auxConfigIds = [32];
        fcStore.serialConfig.ports = [{ functions: ["RUNCAM_DEVICE_CONTROL"] }] as typeof fcStore.serialConfig.ports;
        const camera: Mode = {
            id: 32,
            entries: [{ kind: "range", auxChannelIndex: -1, modeLogic: 0, sliderRange: [1300, 1700] }],
        };

        await save([camera]);

        expect(openInfo).toHaveBeenCalledExactlyOnceWith("warningTitle", "auxiliaryChannelRequired:modeCameraWifi");
    });
});
