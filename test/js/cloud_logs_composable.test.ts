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
import { effectScope, watch, type EffectScope } from "vue";

const guiLog = vi.hoisted(() => vi.fn());
const getMessage = vi.hoisted(() =>
    vi.fn((key: string, params?: unknown) =>
        params === undefined ? `i18n:${key}` : `i18n:${key}:${JSON.stringify(params)}`,
    ),
);
const showYesNo = vi.hoisted(() => vi.fn<(title: string, text: string, options?: unknown) => Promise<boolean>>());
const userApi = vi.hoisted(() => ({
    getLogs: vi.fn(),
    uploadLog: vi.fn(),
    downloadLogFile: vi.fn(),
    updateLog: vi.fn(),
    deleteLog: vi.fn(),
}));
const isUserLoggedIn = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
const hasStoredLogin = vi.hoisted(() => vi.fn<() => boolean>());

vi.mock("../../src/js/gui_log", () => ({ gui_log: guiLog }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage } }));
vi.mock("../../src/composables/useDialog", () => ({
    useDialog: () => ({
        showYesNo,
        showInfo: vi.fn().mockResolvedValue(undefined),
        openYesNo: vi.fn(),
        openInfo: vi.fn(),
        showWait: vi.fn(),
        close: vi.fn(),
        open: vi.fn(),
    }),
}));
vi.mock("../../src/js/LoginManager", () => {
    const manager = { getUserApi: () => userApi, isUserLoggedIn, hasStoredLogin };
    return { default: manager, loginManager: manager };
});

import {
    describeCloudLogError,
    logEvictedByUpload,
    useCloudLogList,
    useCloudLogUpload,
} from "../../src/composables/useCloudLogs";
import { CloudLogError, MAX_CLOUD_LOG_BYTES, type CloudLog, type CloudLogList } from "../../src/js/UserApi";
import FileSystem from "../../src/js/FileSystem";

const MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock";
const FREE_MESSAGE = "Standard accounts keep the latest 5 logs";

function cloudLog(id: string, created: string, extra: Partial<CloudLog> = {}): CloudLog {
    return { id, name: `${id}.bbl`, created, size: 100, sessions: 1, ...extra };
}

function fiveLogs(): CloudLog[] {
    return [
        cloudLog("c", "2026-03-01T00:00:00Z"),
        cloudLog("e", "2026-05-01T00:00:00Z"),
        cloudLog("a", "2026-01-01T00:00:00Z"),
        cloudLog("d", "2026-04-01T00:00:00Z"),
        cloudLog("b", "2026-02-01T00:00:00Z"),
    ];
}

function logBlob(extra = "\nH Data version:2\n"): Blob {
    return new Blob([MARKER, extra]);
}

function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    let reject: (reason: unknown) => void = () => {};
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

beforeEach(() => {
    guiLog.mockReset();
    getMessage.mockClear();
    showYesNo.mockReset();
    showYesNo.mockResolvedValue(true);
    isUserLoggedIn.mockReset();
    isUserLoggedIn.mockResolvedValue(true);
    hasStoredLogin.mockReset();
    hasStoredLogin.mockReturnValue(false);
    for (const fn of Object.values(userApi)) {
        fn.mockReset();
    }
});

describe("describeCloudLogError", () => {
    it.each([
        [0, "cloudLogNetworkError"],
        [401, "notLoggedIn"],
        [413, "cloudLogTooLarge"],
        [507, "cloudLogStorageFull"],
    ])("translates a %d to %s", (status, key) => {
        const text = describeCloudLogError(new CloudLogError(status, "server text", null));

        expect(getMessage.mock.calls.map(([called]) => called)).toContain(key);
        expect(text.startsWith(`i18n:${key}`)).toBe(true);
    });

    it.each([
        [120, 2],
        [121, 3],
        [60, 1],
        [59, 1],
        [1, 1],
        [0, 1],
        [3600, 60],
    ])("tells a throttled user to wait ceil(%d s / 60) = %d minutes", (seconds, minutes) => {
        expect(describeCloudLogError(new CloudLogError(429, "Too many", seconds))).toBe(
            `i18n:cloudLogThrottled:${JSON.stringify({ minutes })}`,
        );
    });

    it("assumes an hour when the server gives no Retry-After", () => {
        expect(describeCloudLogError(new CloudLogError(429, "Too many", null))).toBe(
            `i18n:cloudLogThrottled:${JSON.stringify({ minutes: 60 })}`,
        );
    });

    it("shows the server text for any other CloudLogError", () => {
        expect(describeCloudLogError(new CloudLogError(400, "Not a blackbox log", null))).toBe("Not a blackbox log");
    });

    it("shows the message of a plain Error", () => {
        expect(describeCloudLogError(new Error("Network unreachable"))).toBe("Network unreachable");
    });

    it("returns a string for a value that is not an Error", () => {
        expect(typeof describeCloudLogError("boom")).toBe("string");
        expect(typeof describeCloudLogError(undefined)).toBe("string");
    });
});

describe("logEvictedByUpload", () => {
    it("picks the oldest log of a full standard account whatever the list order", () => {
        const logs = fiveLogs();

        expect(logEvictedByUpload({ logs, used: 500, message: FREE_MESSAGE })?.id).toBe("a");
        expect(logEvictedByUpload({ logs: [...logs].reverse(), used: 500, message: FREE_MESSAGE })?.id).toBe("a");
    });

    it("picks the oldest when a standard account holds more than five logs", () => {
        const logs = [...fiveLogs(), cloudLog("z", "2025-12-31T23:59:59Z")];

        expect(logEvictedByUpload({ logs, message: FREE_MESSAGE })?.id).toBe("z");
    });

    it("compares created as a time, not as text", () => {
        const logs = [
            cloudLog("whole-second", "2026-01-01T00:00:00Z"),
            cloudLog("half-second-later", "2026-01-01T00:00:00.5Z"),
            cloudLog("later-1", "2026-02-01T00:00:00Z"),
            cloudLog("later-2", "2026-03-01T00:00:00Z"),
            cloudLog("later-3", "2026-04-01T00:00:00Z"),
        ];

        expect(logEvictedByUpload({ logs: [...logs].reverse(), message: FREE_MESSAGE })?.id).toBe("whole-second");
    });

    it("returns null for a standard account with room", () => {
        expect(logEvictedByUpload({ logs: fiveLogs().slice(0, 4), message: FREE_MESSAGE })).toBeNull();
    });

    it.each([
        [6, null],
        [5, "a"],
        [3, "a"],
    ])("follows the limit the server sends (%d)", (limit, evicted) => {
        expect(logEvictedByUpload({ logs: fiveLogs(), limit })?.id ?? null).toBe(evicted);
    });

    it("returns null for a premium account", () => {
        expect(logEvictedByUpload({ logs: fiveLogs(), used: 500 })).toBeNull();
    });

    it("returns null when the list has no logs", () => {
        expect(logEvictedByUpload({ message: FREE_MESSAGE })).toBeNull();
        expect(logEvictedByUpload({})).toBeNull();
    });

    it("does not reorder the list it is given", () => {
        const logs = fiveLogs();
        const ids = logs.map((log) => log.id);

        logEvictedByUpload({ logs, message: FREE_MESSAGE });

        expect(logs.map((log) => log.id)).toEqual(ids);
    });
});

describe("useCloudLogUpload", () => {
    let scope: EffectScope;
    let uploader: ReturnType<typeof useCloudLogUpload>;
    const uploaded = cloudLog("new", "2026-06-01T00:00:00Z");

    beforeEach(() => {
        userApi.getLogs.mockResolvedValue({ logs: [], used: 0 } satisfies CloudLogList);
        userApi.uploadLog.mockResolvedValue(uploaded);
        scope = effectScope();
        scope.run(() => {
            uploader = useCloudLogUpload();
        });
    });

    afterEach(() => {
        scope.stop();
    });

    it("uploads a blackbox log under the given name and reports it as new", async () => {
        const blob = logBlob();

        await expect(uploader.upload(blob, "LOG00001.BFL", {})).resolves.toEqual({ log: uploaded, duplicate: false });

        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
        expect(userApi.uploadLog.mock.calls[0][0]).toBe(blob);
        expect(userApi.uploadLog.mock.calls[0][1]).toBe("LOG00001.BFL");
        expect(uploader.uploading.value).toBe(false);
    });

    it("reports a duplicate when the server returns a log that was already listed", async () => {
        const existing = cloudLog("same", "2026-01-01T00:00:00Z");
        userApi.getLogs.mockResolvedValue({ logs: [existing], used: 100 });
        userApi.uploadLog.mockResolvedValue({ ...existing });

        await expect(uploader.upload(logBlob(), "again.bbl", {})).resolves.toEqual({
            log: existing,
            duplicate: true,
        });
    });

    it("accepts a log of exactly the size limit", async () => {
        const blob = new Blob([MARKER, new Uint8Array(MAX_CLOUD_LOG_BYTES - MARKER.length)]);
        expect(blob.size).toBe(MAX_CLOUD_LOG_BYTES);

        await expect(uploader.upload(blob, "big.bbl", {})).resolves.not.toBeNull();
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
    });

    it("refuses a log over the size limit before any network call", async () => {
        const blob = new Blob([MARKER, new Uint8Array(MAX_CLOUD_LOG_BYTES - MARKER.length + 1)]);

        await expect(uploader.upload(blob, "huge.bbl", {})).resolves.toBeNull();

        expect(userApi.getLogs).not.toHaveBeenCalled();
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(showYesNo).not.toHaveBeenCalled();
        expect(guiLog).toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);
    });

    it.each([
        ["a CLI dump", new Blob(["# diff all\n"])],
        ["an empty file", new Blob([])],
        ["a log with a byte order mark", new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), MARKER])],
        ["a log with leading whitespace", new Blob([` ${MARKER}`])],
    ])("refuses %s before any network call", async (_label, blob) => {
        await expect(uploader.upload(blob, "file.bbl", {})).resolves.toBeNull();

        expect(userApi.getLogs).not.toHaveBeenCalled();
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(showYesNo).not.toHaveBeenCalled();
        expect(guiLog).toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);
    });

    it("asks before replacing the oldest log of a full standard account, and stops when declined", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
        const prompt = deferred<boolean>();
        let uploadingDuringPrompt: boolean | undefined;
        showYesNo.mockImplementation(() => {
            uploadingDuringPrompt = uploader.uploading.value;
            return prompt.promise;
        });

        const result = uploader.upload(logBlob(), "sixth.bbl", {});
        await vi.waitFor(() => expect(showYesNo).toHaveBeenCalledTimes(1));
        expect(uploader.uploading.value).toBe(false);
        prompt.resolve(false);

        await expect(result).resolves.toBeNull();
        expect(uploadingDuringPrompt).toBe(false);
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);
    });

    it("uploads once the user agrees to replace the oldest log", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
        showYesNo.mockResolvedValue(true);

        await expect(uploader.upload(logBlob(), "sixth.bbl", {})).resolves.toEqual({
            log: uploaded,
            duplicate: false,
        });
        expect(showYesNo).toHaveBeenCalledTimes(1);
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
    });

    it("does not prompt again when room is already confirmed", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });

        await expect(uploader.upload(logBlob(), "sixth.bbl", { roomConfirmed: true })).resolves.not.toBeNull();

        expect(showYesNo).not.toHaveBeenCalled();
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
    });

    it("does not prompt a premium account with five or more logs", async () => {
        userApi.getLogs.mockResolvedValue({ logs: [...fiveLogs(), cloudLog("f", "2026-05-02T00:00:00Z")], used: 600 });

        await expect(uploader.upload(logBlob(), "seventh.bbl", {})).resolves.not.toBeNull();

        expect(showYesNo).not.toHaveBeenCalled();
    });

    it("does not prompt a standard account with room", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs().slice(0, 4), used: 400, message: FREE_MESSAGE });

        await expect(uploader.upload(logBlob(), "fifth.bbl", {})).resolves.not.toBeNull();

        expect(showYesNo).not.toHaveBeenCalled();
    });

    it("is uploading only while the request is in flight and tracks progress in percent", async () => {
        const request = deferred<CloudLog>();
        userApi.uploadLog.mockReturnValue(request.promise);

        const result = uploader.upload(logBlob(), "log.bbl", {});
        await vi.waitFor(() => expect(userApi.uploadLog).toHaveBeenCalledTimes(1));
        expect(uploader.uploading.value).toBe(true);

        const options = userApi.uploadLog.mock.calls[0][2] as { onProgress?: (fraction: number) => void };
        options.onProgress?.(0.5);
        expect(uploader.progress.value).toBe(50);
        options.onProgress?.(1);
        expect(uploader.progress.value).toBe(100);

        request.resolve(uploaded);
        await expect(result).resolves.not.toBeNull();
        expect(uploader.uploading.value).toBe(false);
    });

    it("starts a new upload with progress back at zero", async () => {
        userApi.uploadLog.mockImplementation(async (_blob, _name, options: { onProgress?: (f: number) => void }) => {
            options?.onProgress?.(1);
            return uploaded;
        });
        await uploader.upload(logBlob(), "first.bbl", {});

        const request = deferred<CloudLog>();
        userApi.uploadLog.mockReturnValue(request.promise);
        const second = uploader.upload(logBlob(), "second.bbl", {});
        await vi.waitFor(() => expect(userApi.uploadLog).toHaveBeenCalledTimes(2));

        expect(uploader.progress.value).toBe(0);
        request.resolve(uploaded);
        await second;
    });

    it("ignores a second upload while one is in flight", async () => {
        const request = deferred<CloudLog>();
        userApi.uploadLog.mockReturnValue(request.promise);

        const first = uploader.upload(logBlob(), "first.bbl", {});
        await vi.waitFor(() => expect(userApi.uploadLog).toHaveBeenCalledTimes(1));

        await expect(uploader.upload(logBlob(), "second.bbl", {})).resolves.toBeNull();
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
        expect(uploader.uploading.value).toBe(true);

        request.resolve(uploaded);
        await expect(first).resolves.toEqual({ log: uploaded, duplicate: false });
        expect(uploader.uploading.value).toBe(false);
    });

    it("ignores a second upload started in the same tick", async () => {
        const [first, second] = await Promise.all([
            uploader.upload(logBlob(), "first.bbl", {}),
            uploader.upload(logBlob(), "second.bbl", {}),
        ]);

        expect([first, second].filter((result) => result === null)).toHaveLength(1);
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
    });

    it.each([
        [
            "storage full",
            new CloudLogError(507, "Log storage is limited to 500 MB, delete old logs", null),
            "cloudLogStorageFull",
        ],
        ["throttled", new CloudLogError(429, "Too many uploads", 90), "cloudLogThrottled"],
        ["not a log", new CloudLogError(400, "Not a blackbox log", null), "Not a blackbox log"],
        ["offline", new Error("Network unreachable"), "Network unreachable"],
    ])("logs a failed upload (%s) and returns null without throwing", async (_label, error, expected) => {
        userApi.uploadLog.mockRejectedValue(error);

        await expect(uploader.upload(logBlob(), "log.bbl", {})).resolves.toBeNull();

        expect(guiLog.mock.calls.some(([message]) => String(message).includes(expected))).toBe(true);
        expect(uploader.uploading.value).toBe(false);
    });

    it("does not throw and is not left uploading when the log list cannot be fetched", async () => {
        userApi.getLogs.mockRejectedValue(new CloudLogError(500, "boom", null));

        await expect(uploader.upload(logBlob(), "log.bbl", {})).resolves.not.toThrow();
        expect(uploader.uploading.value).toBe(false);
    });

    it("does not throw and is not left uploading when the prompt itself fails", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
        showYesNo.mockRejectedValue(new Error("dialog unavailable"));

        await expect(uploader.upload(logBlob(), "log.bbl", {})).resolves.toBeNull();
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);
    });

    it("cancels the request in flight through its abort signal", async () => {
        userApi.uploadLog.mockImplementation(
            (_blob, _name, options: { signal?: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    options?.signal?.addEventListener("abort", () =>
                        reject(new DOMException("The upload was aborted", "AbortError")),
                    );
                }),
        );

        const result = uploader.upload(logBlob(), "log.bbl", {});
        await vi.waitFor(() => expect(userApi.uploadLog).toHaveBeenCalledTimes(1));
        const signal = (userApi.uploadLog.mock.calls[0][2] as { signal?: AbortSignal }).signal;
        expect(signal).toBeInstanceOf(AbortSignal);

        uploader.cancel();

        expect(signal?.aborted).toBe(true);
        await expect(result).resolves.toBeNull();
        expect(uploader.uploading.value).toBe(false);
    });

    it("can upload again after a cancelled upload", async () => {
        userApi.uploadLog.mockImplementationOnce(
            (_blob, _name, options: { signal?: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    options?.signal?.addEventListener("abort", () =>
                        reject(new DOMException("The upload was aborted", "AbortError")),
                    );
                }),
        );
        const first = uploader.upload(logBlob(), "first.bbl", {});
        await vi.waitFor(() => expect(userApi.uploadLog).toHaveBeenCalledTimes(1));
        uploader.cancel();
        await first;

        await expect(uploader.upload(logBlob(), "second.bbl", {})).resolves.toEqual({
            log: uploaded,
            duplicate: false,
        });
        const secondSignal = (userApi.uploadLog.mock.calls[1][2] as { signal?: AbortSignal }).signal;
        expect(secondSignal?.aborted ?? false).toBe(false);
    });

    it("cancel does nothing when no upload is running", () => {
        expect(() => uploader.cancel()).not.toThrow();
        expect(uploader.uploading.value).toBe(false);
    });

    describe("confirmRoom", () => {
        it("needs no prompt for a premium account", async () => {
            await expect(uploader.confirmRoom({ logs: fiveLogs(), used: 500 })).resolves.toBe(true);
            expect(showYesNo).not.toHaveBeenCalled();
        });

        it("needs no prompt for a standard account with room", async () => {
            await expect(uploader.confirmRoom({ logs: fiveLogs().slice(0, 4), message: FREE_MESSAGE })).resolves.toBe(
                true,
            );
            expect(showYesNo).not.toHaveBeenCalled();
        });

        it.each([true, false])("returns the answer (%s) for a full standard account", async (answer) => {
            showYesNo.mockResolvedValue(answer);

            await expect(uploader.confirmRoom({ logs: fiveLogs(), message: FREE_MESSAGE })).resolves.toBe(answer);
            expect(showYesNo).toHaveBeenCalledTimes(1);
        });

        it("labels the button that keeps the old log as the caller asks", async () => {
            await uploader.confirmRoom({ logs: fiveLogs(), message: FREE_MESSAGE }, "Save without upload");

            expect(showYesNo.mock.calls[0][2]).toMatchObject({ noText: "Save without upload", destructive: true });
        });

        it("names the limit the server sends in the prompt", async () => {
            await uploader.confirmRoom({ logs: fiveLogs().slice(0, 3), limit: 3 });

            expect(getMessage).toHaveBeenCalledWith("cloudLogReplaceConfirm", expect.objectContaining({ limit: 3 }));
        });

        it("fetches the list itself when none is given", async () => {
            userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
            showYesNo.mockResolvedValue(false);

            await expect(uploader.confirmRoom()).resolves.toBe(false);
            expect(userApi.getLogs).toHaveBeenCalledTimes(1);
            expect(showYesNo).toHaveBeenCalledTimes(1);
        });
    });
});

describe("useCloudLogList", () => {
    let scope: EffectScope;
    let list: ReturnType<typeof useCloudLogList>;

    beforeEach(() => {
        scope = effectScope();
        scope.run(() => {
            list = useCloudLogList();
        });
    });

    afterEach(() => {
        scope.stop();
    });

    it("loads the logs newest first with the storage used and account message", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });

        await list.load();

        expect(list.logs.value.map((log) => log.id)).toEqual(["e", "d", "c", "b", "a"]);
        expect(list.used.value).toBe(500);
        expect(list.message.value).toBe(FREE_MESSAGE);
        expect(list.loading.value).toBe(false);
    });

    it("sorts by time, not by the text of created", async () => {
        userApi.getLogs.mockResolvedValue({
            logs: [
                cloudLog("whole-second", "2026-01-01T00:00:00Z"),
                cloudLog("half-second-later", "2026-01-01T00:00:00.5Z"),
            ],
            used: 200,
        });

        await list.load();

        expect(list.logs.value.map((log) => log.id)).toEqual(["half-second-later", "whole-second"]);
    });

    it("is loading only while the request is in flight", async () => {
        const request = deferred<CloudLogList>();
        userApi.getLogs.mockReturnValue(request.promise);

        const loading = list.load();
        await vi.waitFor(() => expect(userApi.getLogs).toHaveBeenCalled());
        expect(list.loading.value).toBe(true);

        request.resolve({ logs: [], used: 0 });
        await loading;
        expect(list.loading.value).toBe(false);
    });

    it("is not left loading when the request fails", async () => {
        userApi.getLogs.mockRejectedValue(new CloudLogError(500, "boom", null));

        await list.load().catch(() => {});

        expect(list.loading.value).toBe(false);
    });

    it("tells a failed load from an empty account, and recovers on the next load", async () => {
        userApi.getLogs.mockRejectedValueOnce(new CloudLogError(500, "boom", null));
        await list.load();
        expect(list.loadFailed.value).toBe(true);

        userApi.getLogs.mockResolvedValueOnce({ logs: [cloudLog("a", "2026-01-01T00:00:00Z")], used: 100 });
        await list.load();
        expect(list.loadFailed.value).toBe(false);

        userApi.getLogs.mockRejectedValueOnce(new CloudLogError(500, "boom", null));
        await list.load();
        expect(list.loadFailed.value).toBe(true);
        expect(list.logs.value.map((log) => log.id)).toEqual(["a"]);
    });

    it("keeps the logs and reports a failed load when the access token cannot be refreshed", async () => {
        userApi.getLogs.mockResolvedValue({ logs: [cloudLog("a", "2026-01-01T00:00:00Z")], used: 100 });
        await list.load();
        isUserLoggedIn.mockResolvedValue(false);
        hasStoredLogin.mockReturnValue(true);

        await list.load();

        expect(list.loadFailed.value).toBe(true);
        expect(list.logs.value.map((log) => log.id)).toEqual(["a"]);
        expect(guiLog).toHaveBeenLastCalledWith("i18n:cloudLogLoadFailed: i18n:cloudLogNetworkError");
    });

    it("leaves an empty list and does not call the API when signed out", async () => {
        isUserLoggedIn.mockResolvedValue(false);

        await list.load();

        expect(userApi.getLogs).not.toHaveBeenCalled();
        expect(list.logs.value).toEqual([]);
        expect(list.loading.value).toBe(false);
    });

    it("clears a previously loaded list after signing out", async () => {
        userApi.getLogs.mockResolvedValue({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
        await list.load();
        expect(list.logs.value).toHaveLength(5);

        isUserLoggedIn.mockResolvedValue(false);
        await list.load();

        expect(list.logs.value).toEqual([]);
    });

    it("drops the standard account message once the account is premium", async () => {
        userApi.getLogs.mockResolvedValueOnce({ logs: fiveLogs(), used: 500, message: FREE_MESSAGE });
        await list.load();

        userApi.getLogs.mockResolvedValueOnce({ logs: fiveLogs(), used: 500 });
        await list.load();

        expect(list.message.value).toBeFalsy();
    });

    it("treats a response without logs as an empty list", async () => {
        userApi.getLogs.mockResolvedValue({ used: 0 });

        await list.load();

        expect(list.logs.value).toEqual([]);
    });

    describe("update", () => {
        const log = cloudLog("log-1", "2026-01-01T00:00:00Z", { name: "Old name", description: "Old" });

        beforeEach(() => {
            userApi.getLogs.mockResolvedValue({ logs: [log], used: 100 });
            userApi.updateLog.mockImplementation(async (id: string, changes: Partial<CloudLog>) => ({
                ...log,
                id,
                name: changes.name ?? log.name,
                description: changes.description ?? undefined,
            }));
        });

        it("sends the trimmed name and description", async () => {
            await list.update(log, "  Freestyle pack  ", "  Windy day  ");

            expect(userApi.updateLog).toHaveBeenCalledWith("log-1", {
                name: "Freestyle pack",
                description: "Windy day",
            });
        });

        it("keeps the old name when the new one is blank", async () => {
            await list.update(log, "   ", "Notes");

            expect(userApi.updateLog).toHaveBeenCalledWith("log-1", { name: "Old name", description: "Notes" });
        });

        it.each(["", "   ", "\n\t"])("clears the description when it is blank (%j)", async (description) => {
            await list.update(log, "Name", description);

            expect(userApi.updateLog).toHaveBeenCalledWith("log-1", { name: "Name", description: null });
        });
    });

    it("deletes the log by id and no longer lists it", async () => {
        const logs = fiveLogs();
        userApi.getLogs.mockResolvedValueOnce({ logs, used: 500, message: FREE_MESSAGE });
        await list.load();
        userApi.deleteLog.mockResolvedValue(undefined);
        userApi.getLogs.mockResolvedValue({
            logs: logs.filter((log) => log.id !== "c"),
            used: 400,
            message: FREE_MESSAGE,
        });

        const target = list.logs.value.find((log) => log.id === "c") as CloudLog;
        await list.remove(target);

        expect(userApi.deleteLog).toHaveBeenCalledWith("c");
        expect(list.logs.value.map((log) => log.id)).not.toContain("c");
    });

    it("keeps the log listed when the delete fails", async () => {
        const logs = fiveLogs();
        userApi.getLogs.mockResolvedValue({ logs, used: 500, message: FREE_MESSAGE });
        await list.load();
        userApi.deleteLog.mockRejectedValue(new CloudLogError(500, "boom", null));

        await list.remove(logs[0]).catch(() => {});

        expect(list.logs.value.map((log) => log.id)).toContain(logs[0].id);
    });

    it("downloads the log by id", async () => {
        const log = cloudLog("log/1", "2026-01-01T00:00:00Z");
        userApi.downloadLogFile.mockResolvedValue(new TextEncoder().encode(`${MARKER}\n`).buffer);

        await list.download(log).catch(() => {});

        expect(userApi.downloadLogFile).toHaveBeenCalledWith("log/1");
    });
});

function pickerDismissed(): Error {
    const error = new Error("The user aborted a request.");
    error.name = "AbortError";
    return error;
}

describe("cancelling", () => {
    let scope: EffectScope;
    let list: ReturnType<typeof useCloudLogList>;
    let uploader: ReturnType<typeof useCloudLogUpload>;

    beforeEach(() => {
        scope = effectScope();
        scope.run(() => {
            list = useCloudLogList();
            uploader = useCloudLogUpload();
        });
    });

    afterEach(() => {
        scope.stop();
        vi.restoreAllMocks();
    });

    it("says nothing when the save picker is dismissed with a plain AbortError", async () => {
        vi.spyOn(FileSystem, "pickSaveFile").mockRejectedValue(pickerDismissed());

        await list.download(cloudLog("a", "2026-01-01T00:00:00Z"));

        expect(userApi.downloadLogFile).not.toHaveBeenCalled();
        expect(guiLog).not.toHaveBeenCalled();
    });

    it("says nothing when the open picker is dismissed with a plain AbortError", async () => {
        vi.spyOn(FileSystem, "pickOpenFile").mockRejectedValue(pickerDismissed());

        await expect(list.pickLogFile()).resolves.toBeNull();
        expect(guiLog).not.toHaveBeenCalled();
    });

    it("does not send a log cancelled while the account was being checked, and the next upload still goes", async () => {
        const listed = deferred<CloudLogList>();
        userApi.getLogs.mockReturnValueOnce(listed.promise).mockResolvedValue({ logs: [], used: 0 });
        userApi.uploadLog.mockResolvedValue(cloudLog("new", "2026-06-01T00:00:00Z"));

        const first = uploader.upload(logBlob(), "first.bbl");
        await vi.waitFor(() => expect(userApi.getLogs).toHaveBeenCalledTimes(1));
        uploader.cancel();
        listed.resolve({ logs: [], used: 0 });

        await expect(first).resolves.toBeNull();
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);

        await expect(uploader.upload(logBlob(), "second.bbl")).resolves.not.toBeNull();
        expect(userApi.uploadLog).toHaveBeenCalledTimes(1);
    });

    it("shows a confirmed upload as uploading while the account is being checked, so it can be cancelled", async () => {
        const listed = deferred<CloudLogList>();
        userApi.getLogs.mockReturnValueOnce(listed.promise);

        const result = uploader.upload(logBlob(), "log.bbl", { roomConfirmed: true });
        expect(uploader.uploading.value).toBe(true);

        uploader.cancel();
        listed.resolve({ logs: [], used: 0 });

        await expect(result).resolves.toBeNull();
        expect(userApi.uploadLog).not.toHaveBeenCalled();
        expect(uploader.uploading.value).toBe(false);
    });

    it.each([
        ["the account check", userApi.getLogs],
        ["the upload request", userApi.uploadLog],
    ])("settles a cancelled upload while %s never answers", async (_stage, stalled) => {
        userApi.getLogs.mockResolvedValue({ logs: [], used: 0 });
        stalled.mockReturnValueOnce(new Promise(() => {}));

        const result = uploader.upload(logBlob(), "log.bbl", { roomConfirmed: true });
        await vi.waitFor(() => expect(stalled).toHaveBeenCalledTimes(1));
        uploader.cancel();

        await expect(result).resolves.toBeNull();
        expect(uploader.uploading.value).toBe(false);
        expect(guiLog).not.toHaveBeenCalled();
    });

    it("shows an unconfirmed upload as uploading during the account check, so it can be cancelled", async () => {
        userApi.getLogs.mockReturnValueOnce(new Promise(() => {}));

        const result = uploader.upload(logBlob(), "log.bbl");
        await vi.waitFor(() => expect(userApi.getLogs).toHaveBeenCalledTimes(1));
        expect(uploader.uploading.value).toBe(true);
        uploader.cancel();

        await expect(result).resolves.toBeNull();
        expect(uploader.uploading.value).toBe(false);
    });

    it("stays uploading from the account check to the upload when there is nothing to ask", async () => {
        const seen: boolean[] = [];
        const stop = watch(uploader.uploading, (value) => seen.push(value), { flush: "sync" });
        userApi.getLogs.mockResolvedValue({ logs: [], used: 0 });
        userApi.uploadLog.mockResolvedValue(cloudLog("new", "2026-06-01T00:00:00Z"));

        await uploader.upload(logBlob(), "log.bbl");
        stop();

        expect(seen).toEqual([true, false]);
    });

    it("keeps the newest list when an older reload answers last", async () => {
        const older = deferred<CloudLogList>();
        const newer = deferred<CloudLogList>();
        userApi.getLogs.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

        const first = list.load();
        const second = list.load();
        newer.resolve({ logs: [cloudLog("kept", "2026-01-01T00:00:00Z")], used: 100 });
        await second;
        expect(list.loading.value).toBe(false);
        older.resolve({
            logs: [cloudLog("kept", "2026-01-01T00:00:00Z"), cloudLog("deleted", "2026-02-01T00:00:00Z")],
            used: 200,
        });
        await first;

        expect(list.logs.value.map((log) => log.id)).toEqual(["kept"]);
        expect(list.used.value).toBe(100);
        expect(list.loading.value).toBe(false);
    });
});
