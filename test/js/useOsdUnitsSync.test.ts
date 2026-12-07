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
import { nextTick, reactive } from "vue";

vi.mock("../../src/js/localization", () => ({
    i18n: {
        getMessage: (key: string, params?: Record<string, unknown>) =>
            params ? `${key}(${Object.values(params).join("|")})` : key,
    },
}));

interface PendingPrompt {
    resolve: (answer: boolean) => void;
    onDismiss?: () => void;
    onChecked?: (checked: boolean) => void;
}

const mocks = vi.hoisted(() => ({
    showYesNo: vi.fn(),
    gui_log: vi.fn(),
    unitSystem: { value: "metric" },
    osdStore: {} as Record<string, unknown> & {
        unitMode?: number | null;
        dirty?: boolean;
        fetchOsdConfig: ReturnType<typeof vi.fn>;
        saveUnitMode: ReturnType<typeof vi.fn>;
    },
    // boardType 0 is any FC without a MAX7456 (e.g. MSP DisplayPort), which must still be offered the sync.
    fcStore: { config: { boardType: 0, uid: [1, 2, 3] } },
    connectionStore: null as unknown as { connectionValid: boolean; virtualMode: boolean },
    navigationStore: { allowedTabs: ["setup", "osd"], activeTab: "osd" },
    dialogStore: null as unknown as { activeDialog: object | null; close: () => void },
    prompt: null as PendingPrompt | null,
}));

vi.mock("../../src/composables/useDialog", () => ({ useDialog: () => ({ showYesNo: mocks.showYesNo }) }));
vi.mock("../../src/js/gui_log", () => ({ gui_log: mocks.gui_log }));
vi.mock("../../src/composables/useDisplayUnits", () => ({
    useDisplayUnits: () => ({ unitSystem: mocks.unitSystem }),
}));
vi.mock("../../src/stores/osd", () => ({ useOsdStore: () => mocks.osdStore }));
vi.mock("../../src/stores/fc", () => ({ useFlightControllerStore: () => mocks.fcStore }));
vi.mock("../../src/stores/connection", () => ({ useConnectionStore: () => mocks.connectionStore }));
vi.mock("../../src/stores/navigation", () => ({ useNavigationStore: () => mocks.navigationStore }));
vi.mock("../../src/stores/dialog", () => ({ useDialogStore: () => mocks.dialogStore }));

// The FC reports imperial (0); the app is set to metric (1).
function resetOsdStore() {
    mocks.osdStore = {
        unitMode: 0,
        dirty: false,
        state: { haveOsdFeature: true },
        fetchOsdConfig: vi.fn().mockResolvedValue(undefined),
        saveUnitMode: vi.fn().mockResolvedValue(undefined),
    };
}

// Like the real dialog: the prompt sits in the store's slot until answered or closed from outside.
function promptOpens() {
    mocks.showYesNo.mockImplementation(
        (
            _title: string,
            _text: string,
            options: { onDismiss?: () => void; onChecked?: (checked: boolean) => void } = {},
        ) =>
            new Promise<boolean>((resolve) => {
                mocks.prompt = { resolve, onDismiss: options.onDismiss, onChecked: options.onChecked };
                mocks.dialogStore.activeDialog = {};
            }),
    );
}

function answer(value: boolean, dontAskAgain = false) {
    mocks.dialogStore.activeDialog = null;
    mocks.prompt?.onChecked?.(dontAskAgain);
    mocks.prompt?.resolve(value);
}

/** Every prompt is answered at once, like a click on Yes or No with the checkbox as given. */
function answersWith(confirmed: boolean, dontAskAgain = false) {
    mocks.showYesNo.mockImplementation(
        (_title: string, _text: string, options: { onChecked?: (checked: boolean) => void } = {}) => {
            options.onChecked?.(dontAskAgain);
            return Promise.resolve(confirmed);
        },
    );
}

async function flush() {
    for (let i = 0; i < 10; i++) {
        await nextTick();
    }
}

async function loadModule() {
    vi.resetModules();
    return import("../../src/composables/osd/useOsdUnitsSync");
}

describe("displayUnitsToOsdUnitMode", () => {
    it("matches the firmware unit_e order", async () => {
        const { displayUnitsToOsdUnitMode } = await loadModule();
        expect(displayUnitsToOsdUnitMode("imperial")).toBe(0);
        expect(displayUnitsToOsdUnitMode("metric")).toBe(1);
        expect(displayUnitsToOsdUnitMode("british")).toBe(2);
    });
});

describe("OSD units sync", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetOsdStore();
        mocks.unitSystem.value = "metric";
        mocks.fcStore.config.uid = [1, 2, 3];
        mocks.connectionStore = reactive({ connectionValid: true, virtualMode: false });
        mocks.navigationStore.activeTab = "osd";
        mocks.prompt = null;
        mocks.dialogStore = reactive({
            activeDialog: null as object | null,
            close() {
                this.activeDialog = null;
                const prompt = mocks.prompt;
                prompt?.onDismiss?.();
                prompt?.resolve(false);
            },
        });
        answersWith(true);
    });

    /** The OSD tab (re)loads its config and reports ready, which runs the check. */
    async function loadOsdTab(setOsdTabReady: (ready: boolean) => void) {
        setOsdTabReady(false);
        setOsdTabReady(true);
        await flush();
    }

    it("asks when the OSD tab loads with units that differ, and writes them on Yes", async () => {
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.showYesNo).toHaveBeenCalledWith(
            "osdUnitsSyncTitle",
            "osdUnitsSyncText(displayUnitsMetric)",
            expect.objectContaining({ onDismiss: expect.any(Function) }),
        );
        expect(mocks.osdStore.fetchOsdConfig).not.toHaveBeenCalled();
        expect(mocks.osdStore.saveUnitMode).toHaveBeenCalledWith(1);
        expect(mocks.gui_log).toHaveBeenCalledWith("osdUnitsSyncDone(displayUnitsMetric)");
    });

    it("does not ask when the units already match", async () => {
        mocks.osdStore.unitMode = 1;
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.showYesNo).not.toHaveBeenCalled();
        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalled();
    });

    it("does not ask when the FC has no OSD feature", async () => {
        mocks.osdStore.state = { haveOsdFeature: false };
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.showYesNo).not.toHaveBeenCalled();
    });

    it("does not ask in virtual mode", async () => {
        mocks.connectionStore.virtualMode = true;
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.showYesNo).not.toHaveBeenCalled();
    });

    it("does not ask outside the OSD tab, and never reads the FC itself", async () => {
        mocks.navigationStore.activeTab = "setup";
        const { offerOsdUnitsSync } = await loadModule();

        await offerOsdUnitsSync({ force: true });

        expect(mocks.showYesNo).not.toHaveBeenCalled();
        expect(mocks.osdStore.fetchOsdConfig).not.toHaveBeenCalled();
    });

    it("leaves the FC alone on a plain No, and asks again on the next load", async () => {
        answersWith(false);
        const { setOsdTabReady } = await loadModule();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalled();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("offers the don't-ask-again checkbox", async () => {
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.showYesNo).toHaveBeenCalledWith(
            expect.any(String),
            expect.any(String),
            expect.objectContaining({ checkboxText: "osdUnitsSyncDontAsk" }),
        );
    });

    it("stops asking on later loads after No with don't ask again, until forced", async () => {
        answersWith(false, true);
        const { offerOsdUnitsSync, setOsdTabReady } = await loadModule();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalled();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(1);

        // Options closes with the OSD tab open.
        await offerOsdUnitsSync({ force: true });
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("carries a units change made away from the OSD tab to its next load, even when silenced", async () => {
        answersWith(false, true);
        const { offerOsdUnitsSync, setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(1);

        setOsdTabReady(false);
        mocks.navigationStore.activeTab = "setup";
        await offerOsdUnitsSync({ force: true });
        expect(mocks.showYesNo).toHaveBeenCalledTimes(1);

        mocks.navigationStore.activeTab = "osd";
        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);

        // Used up by that load.
        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("carries a units change made while the OSD tab is still loading to that load", async () => {
        answersWith(false, true);
        const { offerOsdUnitsSync, setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        setOsdTabReady(false);
        await offerOsdUnitsSync({ force: true });
        expect(mocks.showYesNo).toHaveBeenCalledTimes(1);

        setOsdTabReady(true);
        await flush();
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("remembers a don't-ask-again for each board separately", async () => {
        answersWith(false, true);
        const { setOsdTabReady } = await loadModule();

        await loadOsdTab(setOsdTabReady);
        mocks.fcStore.config.uid = [4, 5, 6];
        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);

        mocks.fcStore.config.uid = [1, 2, 3];
        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("closes the prompt on disconnect without writing, and asks again on the next load", async () => {
        promptOpens();
        const { setOsdTabReady } = await loadModule();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.dialogStore.activeDialog).not.toBeNull();

        mocks.connectionStore.connectionValid = false;
        await flush();
        expect(mocks.dialogStore.activeDialog).toBeNull();
        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalled();

        // A dismissal is not an answer.
        mocks.connectionStore.connectionValid = true;
        answersWith(true);
        await loadOsdTab(setOsdTabReady);
        expect(mocks.osdStore.saveUnitMode).toHaveBeenCalledWith(1);
    });

    it("asks on the next load after a prompt another dialog replaced", async () => {
        promptOpens();
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        mocks.dialogStore.close();
        await flush();

        await loadOsdTab(setOsdTabReady);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
    });

    it("runs a request made during a check once that check ends, with the new units", async () => {
        promptOpens();
        const { offerOsdUnitsSync, setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        // Options closes with British while the metric prompt is still open.
        mocks.unitSystem.value = "british";
        void offerOsdUnitsSync({ force: true });
        answer(true);
        await flush();

        // The stale metric answer is not written; the queued check asks for British instead.
        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalledWith(1);
        expect(mocks.showYesNo).toHaveBeenCalledTimes(2);
        expect(mocks.showYesNo).toHaveBeenLastCalledWith(
            "osdUnitsSyncTitle",
            "osdUnitsSyncText(displayUnitsBritish)",
            expect.anything(),
        );
    });

    it("folds into pending OSD tab edits instead of writing over them", async () => {
        mocks.osdStore.dirty = true;
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.osdStore.saveUnitMode).not.toHaveBeenCalled();
        expect(mocks.osdStore.unitMode).toBe(1);
        // Nothing was written yet, so the log says the tab's Save does it.
        expect(mocks.gui_log).toHaveBeenCalledWith("osdUnitsSyncPending(displayUnitsMetric)");
        expect(mocks.gui_log).not.toHaveBeenCalledWith("osdUnitsSyncDone(displayUnitsMetric)");
    });

    it("tells the user when writing the units fails", async () => {
        mocks.osdStore.saveUnitMode.mockRejectedValue(new Error("MSP timeout"));
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const { setOsdTabReady } = await loadModule();
        await loadOsdTab(setOsdTabReady);

        expect(mocks.gui_log).toHaveBeenCalledWith("osdUnitsSyncFailed");
        expect(mocks.gui_log).not.toHaveBeenCalledWith("osdUnitsSyncDone(displayUnitsMetric)");
        consoleError.mockRestore();
    });
});
