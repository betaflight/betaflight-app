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

import { computed, ref } from "vue";
import FileSystem from "@/js/FileSystem";
import { i18n } from "@/js/localization";
import { gui_log } from "@/js/gui_log";
import loginManager from "@/js/LoginManager";
import { startsWithBlackboxMarker } from "@/js/blackbox/log_marker";
import {
    CloudLogError,
    MAX_CLOUD_LOG_BYTES,
    STANDARD_CLOUD_LOG_LIMIT,
    type CloudLog,
    type CloudLogList,
} from "@/js/UserApi";
import { useDialog } from "@/composables/useDialog";

export interface CloudLogUploadResult {
    log: CloudLog;
    /** The account already had this exact log, so nothing new was stored. */
    duplicate: boolean;
}

function isAbort(error: unknown): boolean {
    return error instanceof Error && error.name === "AbortError";
}

/** The user-facing reason a log request failed. */
export function describeCloudLogError(error: unknown): string {
    if (error instanceof CloudLogError) {
        switch (error.status) {
            case 0:
                return i18n.getMessage("cloudLogNetworkError");
            case 401:
                return i18n.getMessage("notLoggedIn");
            case 413:
                return i18n.getMessage("cloudLogTooLarge");
            case 429:
                return i18n.getMessage("cloudLogThrottled", {
                    minutes: Math.max(1, Math.ceil((error.retryAfterSeconds ?? 3600) / 60)),
                });
            case 507:
                return i18n.getMessage("cloudLogStorageFull");
            default:
                return error.message;
        }
    }
    return error instanceof Error ? error.message : String(error);
}

/** How many logs the account keeps, or null when uploads delete nothing. */
function logLimit(list: CloudLogList): number | null {
    return list.limit ?? (list.message ? STANDARD_CLOUD_LOG_LIMIT : null);
}

/** The log a standard account deletes on its next upload, or null when nothing would be deleted. */
export function logEvictedByUpload(list: CloudLogList): CloudLog | null {
    const logs = list.logs ?? [];
    const limit = logLimit(list);
    if (limit === null || logs.length < limit) {
        return null;
    }
    return logs.reduce((oldest, log) => (Date.parse(log.created) < Date.parse(oldest.created) ? log : oldest), logs[0]);
}

/** Upload blackbox logs to the signed-in user's cloud logs, with progress and the checks the server would fail. */
export function useCloudLogUpload() {
    const dialog = useDialog();
    const uploading = ref(false);
    const progress = ref(0);
    let controller: AbortController | null = null;
    let busy = false;

    /**
     * Ask before an upload that would delete the oldest log of a standard account.
     * @param noText the label of the button that keeps the old log
     * @returns false when the user keeps the old log
     */
    async function confirmRoom(list?: CloudLogList, noText = i18n.getMessage("cancel")): Promise<boolean> {
        const current = list ?? (await loginManager.getUserApi().getLogs());
        const evicted = logEvictedByUpload(current);
        if (!evicted) {
            return true;
        }
        return await dialog.showYesNo(
            i18n.getMessage("cloudLogReplaceTitle"),
            i18n.getMessage("cloudLogReplaceConfirm", {
                limit: logLimit(current),
                name: evicted.name,
            }),
            { yesText: i18n.getMessage("cloudLogReplaceYes"), noText, destructive: true },
        );
    }

    /**
     * Check, confirm and upload one log, reporting the outcome in the log toast.
     * @param roomConfirmed the caller already ran confirmRoom()
     * @returns null when the log was not uploaded
     */
    async function upload(
        file: Blob,
        name: string,
        { roomConfirmed = false }: { roomConfirmed?: boolean } = {},
    ): Promise<CloudLogUploadResult | null> {
        if (busy) {
            return null;
        }
        busy = true;
        const operation = new AbortController();
        controller = operation;
        const cancelled = new Promise<never>((_resolve, reject) => {
            operation.signal.addEventListener("abort", () => reject(operation.signal.reason));
        });
        cancelled.catch(() => {});
        progress.value = 0;
        uploading.value = roomConfirmed;
        try {
            if (file.size > MAX_CLOUD_LOG_BYTES) {
                gui_log(`${i18n.getMessage("cloudLogUploadFailed")}: ${i18n.getMessage("cloudLogTooLarge")}`);
                return null;
            }
            if (!(await startsWithBlackboxMarker(file))) {
                gui_log(`${i18n.getMessage("cloudLogUploadFailed")}: ${i18n.getMessage("cloudLogNotBlackbox")}`);
                return null;
            }

            uploading.value = true;
            const api = loginManager.getUserApi();
            const before = await Promise.race([cancelled, api.getLogs()]);
            if (!roomConfirmed && logEvictedByUpload(before)) {
                uploading.value = false;
                if (!(await confirmRoom(before))) {
                    return null;
                }
            }
            if (operation.signal.aborted) {
                return null;
            }

            uploading.value = true;
            const log = await Promise.race([
                cancelled,
                api.uploadLog(file, name, {
                    onProgress: (fraction) => {
                        progress.value = Math.round(fraction * 100);
                    },
                    signal: operation.signal,
                }),
            ]);
            const duplicate = (before.logs ?? []).some((existing) => existing.id === log.id);
            gui_log(
                i18n.getMessage(duplicate ? "cloudLogAlreadyUploaded" : "cloudLogUploadSuccess", { name: log.name }),
            );
            return { log, duplicate };
        } catch (error) {
            if (!operation.signal.aborted) {
                gui_log(`${i18n.getMessage("cloudLogUploadFailed")}: ${describeCloudLogError(error)}`);
            }
            return null;
        } finally {
            controller = null;
            uploading.value = false;
            busy = false;
        }
    }

    function cancel() {
        controller?.abort();
    }

    return { uploading, progress, confirmRoom, upload, cancel };
}

/** Save one of the user's cloud logs to a file they pick. */
async function downloadCloudLog(log: CloudLog) {
    try {
        const name = /\.(bbl|bfl|txt)$/i.test(log.name) ? log.name : `${log.name}.bbl`;
        const file = await FileSystem.pickSaveFile(
            name,
            i18n.getMessage("fileSystemPickerFiles", { typeof: "BBL" }),
            ".bbl",
            "cloud-log-file",
        );
        // Android returns null when the picker is dismissed; the other platforms throw AbortError.
        if (!file) {
            return;
        }
        await FileSystem.writeFile(file, await loginManager.getUserApi().downloadLogFile(log.id));
        gui_log(i18n.getMessage("cloudLogDownloadSuccess", { name: file.name }));
    } catch (error) {
        if (!isAbort(error)) {
            gui_log(`${i18n.getMessage("cloudLogDownloadFailed")}: ${describeCloudLogError(error)}`);
        }
    }
}

/** Pick a log file from disk to upload. */
async function pickCloudLogFile(): Promise<{ blob: Blob; name: string } | null> {
    try {
        const file = await FileSystem.pickOpenFile(
            i18n.getMessage("fileSystemPickerFiles", { typeof: "BBL" }),
            [".bbl", ".bfl", ".txt"],
            "cloud-log-file",
        );
        if (!file) {
            return null;
        }
        return { blob: await FileSystem.readFileAsBlob(file), name: file.name };
    } catch (error) {
        if (!isAbort(error)) {
            gui_log(`${i18n.getMessage("cloudLogUploadFailed")}: ${describeCloudLogError(error)}`);
        }
        return null;
    }
}

/** The signed-in user's cloud logs, newest first, with the actions the Logs tab offers. */
export function useCloudLogList() {
    const loading = ref(false);
    const loadFailed = ref(false);
    const list = ref<CloudLogList>({});

    const logs = computed(() =>
        [...(list.value.logs ?? [])].sort((a, b) => Date.parse(b.created) - Date.parse(a.created)),
    );
    const used = computed(() => list.value.used ?? 0);
    const message = computed(() => list.value.message ?? null);

    let loadGeneration = 0;

    async function load() {
        const generation = ++loadGeneration;
        loading.value = true;
        try {
            let latest: CloudLogList = {};
            if (await loginManager.isUserLoggedIn()) {
                latest = await loginManager.getUserApi().getLogs();
            } else if (loginManager.hasStoredLogin()) {
                // A refused login clears the stored one, so the server could not be reached.
                throw new CloudLogError(0, "Unable to obtain access token");
            }
            if (generation === loadGeneration) {
                list.value = latest;
                loadFailed.value = false;
            }
        } catch (error) {
            if (generation === loadGeneration) {
                loadFailed.value = true;
                gui_log(`${i18n.getMessage("cloudLogLoadFailed")}: ${describeCloudLogError(error)}`);
            }
        } finally {
            if (generation === loadGeneration) {
                loading.value = false;
            }
        }
    }

    async function update(log: CloudLog, name: string, description: string) {
        try {
            await loginManager.getUserApi().updateLog(log.id, {
                name: name.trim() || log.name,
                description: description.trim() || null,
            });
            gui_log(i18n.getMessage("cloudLogUpdateSuccess"));
            await load();
            return true;
        } catch (error) {
            gui_log(`${i18n.getMessage("cloudLogUpdateFailed")}: ${describeCloudLogError(error)}`);
            return false;
        }
    }

    async function remove(log: CloudLog) {
        try {
            await loginManager.getUserApi().deleteLog(log.id);
            gui_log(i18n.getMessage("cloudLogDeleteSuccess", { name: log.name }));
        } catch (error) {
            gui_log(`${i18n.getMessage("cloudLogDeleteFailed")}: ${describeCloudLogError(error)}`);
        }
        await load();
    }

    return {
        loading,
        loadFailed,
        logs,
        used,
        message,
        load,
        download: downloadCloudLog,
        update,
        remove,
        pickLogFile: pickCloudLogFile,
    };
}
