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
import { flushPromises, shallowMount } from "@vue/test-utils";
import type { CloudLog, CloudLogUpdate } from "../../src/js/UserApi";

const showYesNo = vi.hoisted(() => vi.fn<(title: string, text: string, options?: unknown) => Promise<boolean>>());
const userApi = vi.hoisted(() => ({
    getLogs: vi.fn(),
    updateLog: vi.fn<(id: string, update: CloudLogUpdate) => Promise<unknown>>(),
    deleteLog: vi.fn<(id: string) => Promise<void>>(),
    uploadLog: vi.fn(),
}));
const fileSystem = vi.hoisted(() => ({ pickOpenFile: vi.fn(), readFileAsBlob: vi.fn<() => Promise<Blob>>() }));

vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/FileSystem", () => ({ default: fileSystem }));
vi.mock("../../src/composables/useDialog", () => ({ useDialog: () => ({ showYesNo }) }));
vi.mock("../../src/js/LoginManager", () => ({
    default: {
        getUserApi: () => userApi,
        isUserLoggedIn: async () => true,
        onLogin: () => () => {},
        onLogout: () => () => {},
    },
}));
vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import CloudLogsTab from "../../src/components/tabs/CloudLogsTab.vue";

const CREATED = "2026-12-01T10:00:00Z";

function cloudLog(extra: Partial<CloudLog> = {}): CloudLog {
    return { id: "a", name: "a.bbl", created: CREATED, size: 100, sessions: 1, ...extra };
}

interface TabVm {
    formatLogDate: (log: CloudLog) => string;
    startEdit: (log: CloudLog) => void;
    saveEdit: () => Promise<void>;
    confirmRemove: (log: CloudLog) => Promise<void>;
    uploadFromFile: () => Promise<void>;
    isEditing: boolean;
}

async function mountTab() {
    const wrapper = shallowMount(CloudLogsTab, {
        global: { renderStubDefaultSlot: true, mocks: { $t: (key: string) => key } },
    });
    await flushPromises();
    return { wrapper, vm: wrapper.vm as unknown as TabVm };
}

describe("CloudLogsTab", () => {
    let mounted: Awaited<ReturnType<typeof mountTab>>;

    beforeEach(async () => {
        vi.clearAllMocks();
        userApi.getLogs.mockResolvedValue({ logs: [cloudLog()], used: 100 });
        userApi.deleteLog.mockResolvedValue(undefined);
        mounted = await mountTab();
    });

    afterEach(() => {
        mounted.wrapper.unmount();
        vi.unstubAllGlobals();
    });

    it.each([
        ["the upload time for a start in year 0000", "0000-01-01T00:00:00Z", CREATED],
        ["the log's own valid start", "2026-11-30T08:30:00Z", "2026-11-30T08:30:00Z"],
        ["the upload time without a start", undefined, CREATED],
    ])("shows %s", (_case, logStart, shown) => {
        expect(mounted.vm.formatLogDate(cloudLog({ logStart }))).toBe(new Date(shown).toLocaleString());
    });

    // Tauri desktop replaces window.confirm with an async function, whose promise is always truthy.
    it("does not delete a log the user decides to keep, whatever window.confirm returns", async () => {
        vi.stubGlobal("confirm", async () => false);
        showYesNo.mockResolvedValue(false);

        await mounted.vm.confirmRemove(cloudLog());

        expect(showYesNo).toHaveBeenCalledOnce();
        expect(userApi.deleteLog).not.toHaveBeenCalled();
    });

    it("deletes a log once the user confirms", async () => {
        showYesNo.mockResolvedValue(true);

        await mounted.vm.confirmRemove(cloudLog());

        expect(userApi.deleteLog).toHaveBeenCalledExactlyOnceWith("a");
    });

    it("does not close a newer edit when an earlier save finishes", async () => {
        let finishSave: () => void = () => {};
        userApi.updateLog.mockReturnValue(
            new Promise((resolve) => {
                finishSave = () => resolve({});
            }),
        );
        mounted.vm.startEdit(cloudLog());
        const saved = mounted.vm.saveEdit();
        mounted.vm.startEdit(cloudLog({ id: "b" }));

        finishSave();
        await saved;
        expect(mounted.vm.isEditing).toBe(true);

        await mounted.vm.saveEdit();
        expect(mounted.vm.isEditing).toBe(false);
    });

    it.each([
        ["uploads a picked file while the tab is open", false, 1],
        ["does not upload a picked file once the tab is closed", true, 0],
    ])("%s", async (_case, close, uploads) => {
        let finishRead: (blob: Blob) => void = () => {};
        fileSystem.pickOpenFile.mockResolvedValue({ name: "a.bbl" });
        fileSystem.readFileAsBlob.mockReturnValue(
            new Promise((resolve) => {
                finishRead = resolve;
            }),
        );
        userApi.uploadLog.mockResolvedValue(cloudLog());

        const upload = mounted.vm.uploadFromFile();
        await flushPromises();
        if (close) {
            mounted.wrapper.unmount();
        }
        finishRead(new Blob(["H Product:Blackbox flight data recorder by Nicholas Sherlock\n"]));
        await upload;

        expect(userApi.uploadLog).toHaveBeenCalledTimes(uploads);
    });

    it("does not call the account empty when the list failed to load", async () => {
        mounted.wrapper.unmount();
        userApi.getLogs.mockRejectedValue(new Error("offline"));
        mounted = await mountTab();

        expect(mounted.wrapper.html()).toContain("cloudLogLoadFailed");
        expect(mounted.wrapper.html()).not.toContain("cloudLogNoLogs");
        expect(mounted.wrapper.html()).not.toContain("cloudLogStorageUsed");
    });
});
