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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, shallowMount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";

const FLASH_TOTAL = 12000;
const FLASH_USED = 10000;
const MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock\n";

function flashImage(): Uint8Array {
    const image = new Uint8Array(FLASH_TOTAL).fill(0xff);
    for (let i = 0; i < FLASH_USED; i++) {
        image[i] = (i * 7) & 0x7f;
    }
    image.set(new TextEncoder().encode(MARKER), 0);
    return image;
}

const flash = flashImage();
const written: Uint8Array[] = [];
const order: string[] = [];

const cloud = vi.hoisted(() => ({
    confirmRoom: vi.fn<() => Promise<boolean>>(),
    upload: vi.fn<(file: Blob, name: string, options?: { roomConfirmed?: boolean }) => Promise<unknown>>(),
    cancel: vi.fn(),
}));
const erase = vi.hoisted(() => ({ start: vi.fn(), cancel: vi.fn() }));
const session = vi.hoisted(() => ({ signedIn: true }));
const reads = vi.hoisted(() => ({ held: false, pending: [] as (() => void)[] }));

vi.mock("@/composables/useCloudLogs", () => ({
    useCloudLogUpload: () => ({ uploading: ref(false), progress: ref(0), ...cloud }),
    describeCloudLogError: (error: unknown) => String(error),
}));

vi.mock("@/composables/useDataflashErase", () => ({
    useDataflashErase: () => ({ isErasing: ref(false), start: erase.start, cancel: erase.cancel }),
}));

vi.mock("@/composables/useTabLoad", () => ({ runTabLoad: vi.fn() }));

vi.mock("@/js/gui_log", () => ({ gui_log: vi.fn() }));

vi.mock("@/js/LoginManager", () => ({
    default: { isUserLoggedIn: async () => session.signedIn, onLogin: () => () => {}, onLogout: () => () => {} },
}));

vi.mock("@/js/FileSystem", () => ({
    default: {
        pickSaveFile: vi.fn().mockResolvedValue({ name: "RENAMED_BY_USER.BBL" }),
        openFile: vi.fn().mockResolvedValue({}),
        writeChunck: vi.fn(async (_writer: unknown, chunk: Blob) => {
            written.push(new Uint8Array(await chunk.arrayBuffer()));
        }),
        closeFile: vi.fn().mockResolvedValue(undefined),
    },
}));

vi.mock("@/composables/onboardLogging/useOnboardLoggingData", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/composables/onboardLogging/useOnboardLoggingData")>();
    return {
        ...original,
        useOnboardLoggingData: () => ({
            loadOnboardLoggingData: vi.fn(),
            requestSdcardSummary: vi.fn(),
            rebootToMassStorage: vi.fn(),
            requestDataflashSummary: (onDone?: () => void) => queueMicrotask(() => onDone?.()),
            readDataflash: (
                address: number,
                blockSize: number,
                onChunkRead: (address: number, data: DataView | null, compressed?: number | null) => void,
            ) => {
                const chunk = flash.slice(address, Math.min(address + blockSize, FLASH_TOTAL));
                const reply = () => onChunkRead(address, new DataView(chunk.buffer), null);
                if (reads.held) {
                    reads.pending.push(reply);
                } else {
                    queueMicrotask(reply);
                }
            },
        }),
    };
});

import { gui_log } from "../../src/js/gui_log";
import { i18n } from "../../src/js/localization";
import FileSystem from "../../src/js/FileSystem";
import OnboardLoggingTab from "../../src/components/tabs/OnboardLoggingTab.vue";
import { useFlightControllerStore } from "../../src/stores/fc";
import { useConnectionStore } from "../../src/stores/connection";
import { useAuthStore } from "../../src/stores/auth";
import { MAX_CLOUD_LOG_BYTES } from "../../src/js/UserApi";

interface TabVm {
    flashSaveBegin: (alsoErase?: boolean) => Promise<void>;
    flashSaveCancel: () => void;
    cancelCloudUpload: () => void;
    setUploadToCloud: (value: boolean) => void;
    cloudUploadTooLarge: boolean;
    saveDone: boolean;
    saveOpen: boolean;
}

function mountTab({ signedIn = true, uploadSwitch = true, used = FLASH_USED } = {}) {
    const fcStore = useFlightControllerStore();
    fcStore.dataflash = { ready: true, supported: true, sectors: 3, totalSize: FLASH_TOTAL, usedSize: used };
    useConnectionStore().connectedTo = { type: "serial", id: "/dev/ttyACM0" };
    session.signedIn = signedIn;
    useAuthStore().isLoggedIn = signedIn;

    const wrapper = shallowMount(OnboardLoggingTab, {
        global: { renderStubDefaultSlot: true, mocks: { $t: (key: string) => key } },
    });
    const vm = wrapper.vm as unknown as TabVm;
    vm.setUploadToCloud(uploadSwitch);
    return { wrapper, vm };
}

async function save(vm: TabVm, alsoErase = false) {
    await vm.flashSaveBegin(alsoErase);
    for (let i = 0; i < 20; i++) {
        await flushPromises();
    }
}

describe("Onboard Logging flash save with cloud upload", () => {
    let wrapper: ReturnType<typeof mountTab>["wrapper"] | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.spyOn(i18n, "getMessage").mockImplementation((key) => key);
        written.length = 0;
        order.length = 0;
        reads.held = false;
        reads.pending.length = 0;
        setActivePinia(createPinia());
        cloud.confirmRoom.mockResolvedValue(true);
        cloud.upload.mockImplementation(async () => {
            order.push("upload");
            return { log: { id: "a" }, duplicate: false };
        });
        erase.start.mockImplementation(async () => {
            order.push("erase");
        });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
    });

    it("uploads the used flash bytes, under the name the user saved, once the local save is done", async () => {
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm);

        expect(cloud.confirmRoom).toHaveBeenCalledOnce();
        expect(cloud.upload).toHaveBeenCalledOnce();
        const [file, name, options] = cloud.upload.mock.calls[0];
        expect(name).toBe("RENAMED_BY_USER.BBL");
        expect(options).toEqual({ roomConfirmed: true });
        expect(file.size).toBe(FLASH_USED);
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(flash.slice(0, FLASH_USED));

        const local = new Uint8Array(written.reduce((total, chunk) => total + chunk.length, 0));
        written.reduce((offset, chunk) => (local.set(chunk, offset), offset + chunk.length), 0);
        expect(local.slice(0, FLASH_USED)).toEqual(flash.slice(0, FLASH_USED));
        expect(mounted.vm.saveDone).toBe(true);
    });

    it("does not upload or ask when the switch is off", async () => {
        const mounted = mountTab({ uploadSwitch: false });
        wrapper = mounted.wrapper;

        await save(mounted.vm);

        expect(cloud.confirmRoom).not.toHaveBeenCalled();
        expect(cloud.upload).not.toHaveBeenCalled();
        expect(mounted.vm.saveDone).toBe(true);
    });

    it("does not upload when signed out, even with the switch on", async () => {
        const mounted = mountTab({ signedIn: false });
        wrapper = mounted.wrapper;

        await save(mounted.vm);

        expect(cloud.upload).not.toHaveBeenCalled();
        expect(mounted.vm.saveDone).toBe(true);
    });

    it("still saves locally when the user keeps their oldest cloud log", async () => {
        cloud.confirmRoom.mockResolvedValue(false);
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm);

        expect(cloud.upload).not.toHaveBeenCalled();
        expect(written.length).toBeGreaterThan(0);
        expect(mounted.vm.saveDone).toBe(true);
    });

    it("erases only after the upload has finished", async () => {
        let finishUpload: () => void = () => {};
        cloud.upload.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finishUpload = () => {
                        order.push("upload");
                        resolve({ log: { id: "a" }, duplicate: false });
                    };
                }),
        );
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);
        expect(cloud.upload).toHaveBeenCalledOnce();
        expect(erase.start).not.toHaveBeenCalled();

        finishUpload();
        await flushPromises();
        expect(order).toEqual(["upload", "erase"]);
    });

    it("still erases after a failed upload, because the local file is saved", async () => {
        cloud.upload.mockResolvedValue(null);
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);

        expect(cloud.upload).toHaveBeenCalledOnce();
        expect(erase.start).toHaveBeenCalledOnce();
    });

    it("keeps the flash when the upload is cancelled during Save & Erase", async () => {
        let stopUpload: () => void = () => {};
        cloud.upload.mockImplementation(
            () =>
                new Promise((resolve) => {
                    stopUpload = () => resolve(null);
                }),
        );
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);
        mounted.vm.cancelCloudUpload();
        expect(cloud.cancel).toHaveBeenCalledOnce();
        stopUpload();
        await flushPromises();

        expect(erase.start).not.toHaveBeenCalled();
        expect(gui_log).toHaveBeenCalledExactlyOnceWith("dataflashEraseCancelled");
        expect(mounted.vm.saveDone).toBe(true);
    });

    it("does not start a second save or an erase while the account is being checked", async () => {
        let answer: (room: boolean) => void = () => {};
        cloud.confirmRoom.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        );
        const mounted = mountTab();
        wrapper = mounted.wrapper;
        const buttons = (attribute: string) =>
            mounted.wrapper.findAll(".dataflash-buttons > *").map((button) => button.attributes(attribute));

        await save(mounted.vm);
        expect(buttons("disabled")).toEqual(["true", "true", "true"]);
        expect(buttons("loading")).toEqual(["false", "true", "true"]);
        await save(mounted.vm);
        expect(FileSystem.pickSaveFile).toHaveBeenCalledOnce();

        answer(false);
        for (let i = 0; i < 20; i++) {
            await flushPromises();
        }
        expect(mounted.vm.saveDone).toBe(true);
        expect(buttons("disabled")).toEqual(["false", "false", "false"]);
        expect(buttons("loading")).toEqual(["false", "false", "false"]);
    });

    it("still saves the file, without an upload or erase, when the tab closes during the account check", async () => {
        let answer: (room: boolean) => void = () => {};
        cloud.confirmRoom.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        );
        const mounted = mountTab();

        await save(mounted.vm, true);
        mounted.wrapper.unmount();
        answer(true);
        for (let i = 0; i < 20; i++) {
            await flushPromises();
        }

        expect(FileSystem.closeFile).toHaveBeenCalledOnce();
        expect(cloud.upload).not.toHaveBeenCalled();
        expect(erase.start).not.toHaveBeenCalled();
        expect(vi.mocked(gui_log).mock.calls).toEqual([["cloudLogUploadFailed"], ["dataflashEraseSkipped"]]);
    });

    it("waits for the local file to close before erasing", async () => {
        let finishClose: () => void = () => {};
        vi.mocked(FileSystem.closeFile).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishClose = resolve;
                }),
        );
        const mounted = mountTab({ uploadSwitch: false });
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);
        expect(FileSystem.closeFile).toHaveBeenCalledOnce();
        expect(erase.start).not.toHaveBeenCalled();

        finishClose();
        await flushPromises();
        expect(erase.start).toHaveBeenCalledOnce();
    });

    it("neither uploads nor erases when the local file fails to close", async () => {
        vi.mocked(FileSystem.closeFile).mockRejectedValueOnce(new Error("disk full"));
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);

        expect(gui_log).toHaveBeenCalledOnce();
        expect(cloud.upload).not.toHaveBeenCalled();
        expect(erase.start).not.toHaveBeenCalled();
        expect(mounted.vm.saveDone).toBe(false);
        expect(mounted.vm.saveOpen).toBe(false);
    });

    it("closes the dialog and keeps the flash when writing the local file fails", async () => {
        vi.mocked(FileSystem.writeChunck).mockRejectedValueOnce(new Error("disk full"));
        vi.mocked(FileSystem.closeFile).mockRejectedValueOnce(new Error("stream errored"));
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);

        expect(gui_log).toHaveBeenCalledExactlyOnceWith("dataflashFileWriteFailed");
        expect(FileSystem.closeFile).toHaveBeenCalledOnce();
        expect(cloud.upload).not.toHaveBeenCalled();
        expect(erase.start).not.toHaveBeenCalled();
        expect(mounted.vm.saveOpen).toBe(false);
    });

    it("closes the dialog when the local file cannot be opened", async () => {
        vi.mocked(FileSystem.openFile).mockRejectedValueOnce(new Error("no permission"));
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        await save(mounted.vm, true);

        expect(gui_log).toHaveBeenCalledWith("dataflashFileWriteFailed");
        expect(erase.start).not.toHaveBeenCalled();
        expect(mounted.vm.saveOpen).toBe(false);
    });

    describe("when the upload outlives the connection or the tab", () => {
        let finishUpload: () => void;

        beforeEach(() => {
            cloud.upload.mockImplementation(
                () =>
                    new Promise((resolve) => {
                        finishUpload = () => resolve({ log: { id: "a" }, duplicate: false });
                    }),
            );
        });

        it("does not erase a flight controller that connected after the save started", async () => {
            const connection = useConnectionStore();
            connection.connectionValid = true;
            const mounted = mountTab();
            wrapper = mounted.wrapper;

            await save(mounted.vm, true);
            connection.connectionValid = false;
            connection.connectionValid = true;
            finishUpload();
            await flushPromises();

            expect(erase.start).not.toHaveBeenCalled();
            expect(gui_log).toHaveBeenCalledOnce();
            expect(mounted.vm.saveOpen).toBe(false);
        });

        it("says the log was not uploaded when closing the tab cancels the upload", async () => {
            cloud.upload.mockImplementation(
                () =>
                    new Promise((resolve) => {
                        cloud.cancel.mockImplementationOnce(() => resolve(null));
                    }),
            );
            const mounted = mountTab();

            await save(mounted.vm);
            mounted.wrapper.unmount();
            await flushPromises();

            expect(cloud.cancel).toHaveBeenCalledOnce();
            expect(gui_log).toHaveBeenCalledExactlyOnceWith("cloudLogUploadFailed");
        });

        it("does not erase once the tab is closed", async () => {
            const mounted = mountTab();

            await save(mounted.vm, true);
            mounted.wrapper.unmount();
            finishUpload();
            await flushPromises();

            expect(erase.start).not.toHaveBeenCalled();
        });

        it("erases the next save made on the new connection", async () => {
            const connection = useConnectionStore();
            connection.connectionValid = true;
            const mounted = mountTab({ uploadSwitch: false });
            wrapper = mounted.wrapper;
            connection.connectionValid = false;
            connection.connectionValid = true;

            await save(mounted.vm, true);

            expect(erase.start).toHaveBeenCalledOnce();
        });
    });

    it("skips the upload when the used flash is larger than the server takes", async () => {
        const mounted = mountTab({ used: MAX_CLOUD_LOG_BYTES + 1 });
        wrapper = mounted.wrapper;

        expect(mounted.vm.cloudUploadTooLarge).toBe(true);
        reads.held = true;
        await mounted.vm.flashSaveBegin(false);
        await flushPromises();
        mounted.vm.flashSaveCancel();
        reads.held = false;
        reads.pending.splice(0).forEach((reply) => reply());
        for (let i = 0; i < 20; i++) {
            await flushPromises();
        }

        expect(cloud.confirmRoom).not.toHaveBeenCalled();
        expect(cloud.upload).not.toHaveBeenCalled();
    });

    it("does not upload a save the user cancelled", async () => {
        const mounted = mountTab();
        wrapper = mounted.wrapper;

        reads.held = true;
        await mounted.vm.flashSaveBegin(false);
        await flushPromises();
        mounted.vm.flashSaveCancel();
        reads.held = false;
        reads.pending.splice(0).forEach((reply) => reply());
        for (let i = 0; i < 20; i++) {
            await flushPromises();
        }

        expect(cloud.upload).not.toHaveBeenCalled();
    });

    it("does not start an upload once the tab is closed mid-save", async () => {
        const mounted = mountTab();

        reads.held = true;
        await mounted.vm.flashSaveBegin(false);
        await flushPromises();
        mounted.wrapper.unmount();
        reads.held = false;
        reads.pending.splice(0).forEach((reply) => reply());
        for (let i = 0; i < 20; i++) {
            await flushPromises();
        }

        expect(cloud.upload).not.toHaveBeenCalled();
    });
});
