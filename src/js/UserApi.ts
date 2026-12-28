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

import LoginApi from "./LoginApi";

const DELETE_ACCOUNT_TIMEOUT_MS = 30000;
const LIST_LOGS_TIMEOUT_MS = 15000;

/*
 * Response bodies of the user API, as far as the app reads them. They are parsed JSON, so these
 * are the contract, not a runtime guarantee.
 */

/** `/api/user`. */
export interface UserProfile {
    name?: string;
    email?: string;
    address?: string;
    country?: string;
    avatar?: string;
}

/** The client a token or passkey was issued to. */
export interface UserClient {
    address?: string;
}

/** One entry of `/api/user/tokens`. */
export interface UserToken {
    id: string | number;
    created?: string;
    expiry?: string;
    details?: string;
    client?: UserClient;
}

/** One entry of `/api/user/passkeys`. */
export interface UserPasskey {
    id: string | number;
    createdAtUtc?: string;
    updatedAtUtc?: string;
    client?: UserClient;
}

/** A cloud backup as `/api/backups` lists it. */
export interface Backup {
    id: number | string;
    name?: string;
    description?: string;
    created?: string;
    key?: string;
}

/** `/api/backups`. */
export interface BackupList {
    backups?: Backup[];
    message?: string;
}

/**
 * The body of `PUT /api/backups/{Id}`. `Id` is capitalised because the server reads it that way.
 * It admits `null` because BackupsTab's edit form starts out with no backup selected.
 */
export interface BackupUpdate {
    Id: Backup["id"] | null;
    name?: string;
    description?: string;
}

/** A downloaded backup file: the name from Content-Disposition, and its text. */
export interface BackupFile {
    name: string;
    file: string;
}

/** The largest blackbox log the user API stores. */
export const MAX_CLOUD_LOG_BYTES = 64 * 1024 * 1024;

/** How many logs a standard account keeps when the server does not send `limit`. */
export const STANDARD_CLOUD_LOG_LIMIT = 5;

/** A blackbox log as `/api/logs` lists it. The server reads the last four from the log's own header. */
export interface CloudLog {
    id: string;
    name: string;
    description?: string;
    created: string;
    size: number;
    sessions: number;
    firmware?: string;
    board?: string;
    craft?: string;
    logStart?: string;
}

/** `/api/logs`. `message` and `limit` are set for standard accounts only; an upload past `limit` deletes the oldest log. */
export interface CloudLogList {
    logs?: CloudLog[];
    used?: number;
    message?: string;
    limit?: number;
}

/** The body of `PUT /api/logs/{id}`. `null` clears a field. */
export interface CloudLogUpdate {
    name?: string | null;
    description?: string | null;
}

export interface CloudLogUploadOptions {
    /** Called with the fraction of the request body sent, from 0 to 1. */
    onProgress?: (fraction: number) => void;
    signal?: AbortSignal;
}

/** A failed log request. `retryAfterSeconds` is set when the server throttled the upload. */
export class CloudLogError extends Error {
    readonly status: number;
    readonly retryAfterSeconds: number | null;

    constructor(status: number, message: string, retryAfterSeconds: number | null = null) {
        super(message);
        this.name = "CloudLogError";
        this.status = status;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

function retryAfterSeconds(header: string | null): number | null {
    const seconds = Number.parseInt(header ?? "", 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** What UserApi needs from LoginApi. */
export type AccessTokenSource = Pick<LoginApi, "getAccessToken" | "signOut" | "userToken">;

/** Read a log response, reporting a connection lost part way like a request that never got through. */
async function readLogBody<T>(body: Promise<T>): Promise<T> {
    try {
        return await body;
    } catch {
        throw new CloudLogError(0, "Network error");
    }
}

export default class UserApi {
    readonly _url = "https://user.betaflight.com";
    _loginApi: AccessTokenSource;

    constructor(loginApi: AccessTokenSource = new LoginApi()) {
        this._loginApi = loginApi;
    }

    async _authHeaders(): Promise<{ Authorization: string }> {
        // Still checked: a JavaScript caller can pass null, which the default does not replace.
        if (!this._loginApi) {
            throw new Error("Login API is not initialized.");
        }

        try {
            const token = await this._loginApi.getAccessToken();
            if (token) {
                return { Authorization: `Bearer ${token}` };
            }
        } catch (error) {
            console.warn(`Unable to obtain access token for User API. ${error}`);
        }
        throw new Error("Unable to obtain access token for User API.");
    }

    /* Profile Functionality */
    async profile(): Promise<UserProfile> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user`, {
            method: "GET",
            headers: {
                ...authHeaders,
            },
        });

        if (response.status === 401) {
            // token is bad - logout
            void this._loginApi.signOut();
            throw new Error("Unauthorized access to User API.");
        }

        if (!response.ok) {
            throw new Error(await response.text());
        }
        return await response.json();
    }

    /** Resolves to the server's parsed reply, which no caller reads. */
    async updateProfile(profile: UserProfile): Promise<unknown> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                ...authHeaders,
            },
            body: JSON.stringify(profile),
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }

        return await response.json();
    }

    /**
     * @param email - the account's own address, which the service requires back as confirmation.
     */
    async deleteAccount(email: string): Promise<void> {
        const authHeaders = await this._authHeaders();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), DELETE_ACCOUNT_TIMEOUT_MS);
        try {
            const response = await fetch(`${this._url}/api/user`, {
                method: "DELETE",
                headers: {
                    ...authHeaders,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ email }),
                signal: controller.signal,
            });

            if (!response.ok) {
                throw new Error(await response.text());
            }
        } finally {
            clearTimeout(timer);
        }
    }

    /* User Token Management Functionality */
    async getTokens(): Promise<UserToken[]> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user/tokens`, {
            method: "GET",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
        return await response.json();
    }

    async deleteToken(tokenId: UserToken["id"]): Promise<void> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user/tokens/${tokenId}`, {
            method: "DELETE",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
    }

    /* User Passkey Management Functionality */
    async getPasskeys(): Promise<UserPasskey[]> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user/passkeys`, {
            method: "GET",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
        return await response.json();
    }

    async deletePasskey(passkeyId: UserPasskey["id"]): Promise<void> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/user/passkeys/${passkeyId}`, {
            method: "DELETE",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
    }

    /* User Backup Functionality */
    async getBackups(): Promise<BackupList> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/backups`, {
            method: "GET",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
        return await response.json();
    }

    async deleteBackup(backupId: Backup["id"]): Promise<void> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/backups/${backupId}`, {
            method: "DELETE",
            headers: {
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
    }

    /**
     * @param data the CLI dump, as plain text
     * @returns the server's parsed reply, which no caller reads
     */
    async uploadBackup(data: string): Promise<unknown> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/backups/file`, {
            method: "POST",
            headers: {
                "Content-Type": "text/plain",
                ...authHeaders,
            },
            body: data,
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
        return await response.json();
    }

    async downloadBackupFile(backupId: Backup["id"]): Promise<BackupFile> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/backups/${backupId}/file`, {
            method: "GET",
            headers: {
                Accept: "text/plain",
                ...authHeaders,
            },
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }

        // Parse filename from Content-Disposition header safely
        const contentDisposition = response.headers.get("Content-Disposition");
        let filename = "backup.txt";

        if (contentDisposition?.includes("filename=")) {
            const parts = contentDisposition.split("filename=");
            if (parts.length > 1) {
                // Remove surrounding quotes and whitespace
                filename = parts[1].trim().replaceAll(/^["']|["']$/g, "");
            }
        }

        // Return raw text content
        const text = await response.text();

        return {
            name: filename,
            file: text,
        };
    }

    async updateBackup(backup: BackupUpdate): Promise<void> {
        const authHeaders = await this._authHeaders();
        const response = await fetch(`${this._url}/api/backups/${backup.Id}`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                ...authHeaders,
            },
            body: JSON.stringify(backup),
        });

        if (!response.ok) {
            throw new Error(await response.text());
        }
    }

    /* User Blackbox Log Functionality */
    /** A refused login has already been cleared, so a login still stored means the server could not be reached. */
    async _logAuthHeaders(): Promise<{ Authorization: string }> {
        try {
            return await this._authHeaders();
        } catch {
            throw new CloudLogError(this._loginApi.userToken() ? 0 : 401, "Unable to obtain access token");
        }
    }

    async _logRequest(path: string, init: RequestInit = {}): Promise<Response> {
        const authHeaders = await this._logAuthHeaders();
        let response: Response;
        try {
            response = await fetch(`${this._url}/api/logs${path}`, {
                ...init,
                headers: { ...init.headers, ...authHeaders },
            });
        } catch {
            throw new CloudLogError(0, "Network error");
        }
        if (!response.ok) {
            throw new CloudLogError(
                response.status,
                (await readLogBody(response.text())) || response.statusText,
                retryAfterSeconds(response.headers.get("Retry-After")),
            );
        }
        return response;
    }

    async getLogs(): Promise<CloudLogList> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), LIST_LOGS_TIMEOUT_MS);
        try {
            const response = await this._logRequest("", { method: "GET", signal: controller.signal });
            return await readLogBody(response.json());
        } catch (error) {
            throw controller.signal.aborted ? new CloudLogError(0, "Request timed out") : error;
        } finally {
            clearTimeout(timer);
        }
    }

    async downloadLogFile(logId: CloudLog["id"]): Promise<ArrayBuffer> {
        const response = await this._logRequest(`/${encodeURIComponent(logId)}/file`, { method: "GET" });
        return await readLogBody(response.arrayBuffer());
    }

    async updateLog(logId: CloudLog["id"], update: CloudLogUpdate): Promise<CloudLog> {
        const response = await this._logRequest(`/${encodeURIComponent(logId)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(update),
        });
        return await readLogBody(response.json());
    }

    async deleteLog(logId: CloudLog["id"]): Promise<void> {
        await this._logRequest(`/${encodeURIComponent(logId)}`, { method: "DELETE" });
    }

    /**
     * Upload one blackbox log. Uploading a log the account already has returns the stored entry.
     * XMLHttpRequest rather than fetch, because only XMLHttpRequest reports upload progress.
     * @param name the name the log is stored under, sent as the multipart file name
     */
    async uploadLog(log: Blob, name: string, { onProgress, signal }: CloudLogUploadOptions = {}): Promise<CloudLog> {
        const authHeaders = await this._logAuthHeaders();
        const body = new FormData();
        body.append("file", log, name);

        return await new Promise<CloudLog>((resolve, reject) => {
            const request = new XMLHttpRequest();
            const abort = () => request.abort();

            request.open("POST", `${this._url}/api/logs/file`);
            request.setRequestHeader("Authorization", authHeaders.Authorization);
            request.upload.onprogress = (event) => {
                if (event.lengthComputable && event.total > 0) {
                    onProgress?.(event.loaded / event.total);
                }
            };
            request.onload = () => {
                signal?.removeEventListener("abort", abort);
                if (request.status >= 200 && request.status < 300) {
                    try {
                        resolve(JSON.parse(request.responseText));
                    } catch (error) {
                        reject(error);
                    }
                    return;
                }
                reject(
                    new CloudLogError(
                        request.status,
                        request.responseText || request.statusText,
                        retryAfterSeconds(request.getResponseHeader("Retry-After")),
                    ),
                );
            };
            request.onerror = () => {
                signal?.removeEventListener("abort", abort);
                reject(new CloudLogError(0, "Network error"));
            };
            request.onabort = () => {
                signal?.removeEventListener("abort", abort);
                reject(new DOMException("Upload cancelled", "AbortError"));
            };

            if (signal?.aborted) {
                reject(new DOMException("Upload cancelled", "AbortError"));
                return;
            }
            signal?.addEventListener("abort", abort);
            request.send(body);
        });
    }
}
