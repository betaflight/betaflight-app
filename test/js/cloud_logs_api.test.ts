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

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import UserApi, {
    CloudLogError,
    MAX_CLOUD_LOG_BYTES,
    STANDARD_CLOUD_LOG_LIMIT,
    type AccessTokenSource,
    type CloudLog,
} from "../../src/js/UserApi";

const BASE = "https://user.betaflight.com";

const sampleLog: CloudLog = {
    id: "log-1",
    name: "LOG00001.BFL",
    created: "2026-12-01T10:00:00Z",
    size: 1234,
    sessions: 2,
    firmware: "Betaflight 2026.12.0",
    board: "STM32F405",
    craft: "Quad",
};

function fakeLoginApi(token: string | null = "access-token", storedLogin = true): AccessTokenSource {
    return {
        getAccessToken: vi.fn<AccessTokenSource["getAccessToken"]>().mockResolvedValue(token),
        signOut: vi.fn<AccessTokenSource["signOut"]>(),
        userToken: vi.fn<AccessTokenSource["userToken"]>().mockReturnValue(storedLogin),
    };
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
    return new Headers(init?.headers).get(name);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected the promise to reject");
}

describe("cloud log constants", () => {
    it("limits a log to 64 MiB and a standard account to 5 logs", () => {
        expect(MAX_CLOUD_LOG_BYTES).toBe(64 * 1024 * 1024);
        expect(STANDARD_CLOUD_LOG_LIMIT).toBe(5);
    });
});

describe("CloudLogError", () => {
    it("is an Error carrying the status, message and retry delay", () => {
        const error = new CloudLogError(429, "slow down", 30);

        expect(error).toBeInstanceOf(Error);
        expect(error.status).toBe(429);
        expect(error.message).toBe("slow down");
        expect(error.retryAfterSeconds).toBe(30);
    });
});

describe("UserApi cloud log requests", () => {
    let fetchMock: Mock<typeof fetch>;

    beforeEach(() => {
        fetchMock = vi.fn<typeof fetch>();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("rejects with a status 0 CloudLogError when the server cannot be reached", async () => {
        fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

        const error = await rejection(new UserApi(fakeLoginApi()).deleteLog("log-1"));

        expect(error).toBeInstanceOf(CloudLogError);
        expect(error).toMatchObject({ status: 0 });
    });

    it.each([
        ["0 while the login is still stored", true, 0],
        ["401 once the server refused the login", false, 401],
    ])("rejects a request without an access token with status %s", async (_case, storedLogin, status) => {
        const api = new UserApi(fakeLoginApi(null, storedLogin));

        for (const request of [api.deleteLog("log-1"), api.uploadLog(new Blob(["x"]), "x.bbl")]) {
            const error = await rejection(request);
            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status });
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["a download", "arrayBuffer", 200, (api: UserApi) => api.downloadLogFile("log-1")],
        ["the list", "json", 200, (api: UserApi) => api.getLogs()],
        ["an edit", "json", 200, (api: UserApi) => api.updateLog("log-1", { name: "x" })],
        ["an error", "text", 500, (api: UserApi) => api.deleteLog("log-1")],
    ] as const)(
        "rejects with status 0 when the connection is lost reading %s",
        async (_case, read, status, request) => {
            const response = new Response(null, { status });
            response[read] = () => Promise.reject(new TypeError("Failed to fetch"));
            fetchMock.mockResolvedValue(response);

            const error = await rejection(request(new UserApi(fakeLoginApi())));

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 0 });
        },
    );

    describe("getLogs", () => {
        function stallUntilAborted(signal: AbortSignal | null | undefined): Promise<never> {
            return new Promise((_resolve, reject) => {
                signal?.addEventListener("abort", () => reject(signal.reason));
            });
        }

        it.each([
            ["the request", (init?: RequestInit) => stallUntilAborted(init?.signal)],
            [
                "the body",
                async (init?: RequestInit) => {
                    const response = new Response();
                    response.json = () => stallUntilAborted(init?.signal);
                    return response;
                },
            ],
        ])("gives up with a status 0 CloudLogError when %s stalls", async (_stage, answer) => {
            vi.useFakeTimers();
            fetchMock.mockImplementation((_url, init) => answer(init));

            const result = rejection(new UserApi(fakeLoginApi()).getLogs());
            await vi.advanceTimersByTimeAsync(15000);

            const error = await result;
            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 0 });
        });

        it("GETs /api/logs with the bearer token and returns the list", async () => {
            const list = { logs: [sampleLog], used: 1234, message: "Standard accounts keep 5 logs" };
            fetchMock.mockResolvedValue(Response.json(list));

            await expect(new UserApi(fakeLoginApi("abc")).getLogs()).resolves.toEqual(list);

            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0];
            expect(String(url)).toBe(`${BASE}/api/logs`);
            expect((init?.method ?? "GET").toUpperCase()).toBe("GET");
            expect(headerOf(init, "Authorization")).toBe("Bearer abc");
        });

        it("rejects with a CloudLogError carrying the status and server text", async () => {
            fetchMock.mockResolvedValue(new Response("storage offline", { status: 503 }));

            const error = await rejection(new UserApi(fakeLoginApi()).getLogs());

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 503, message: "storage offline", retryAfterSeconds: null });
        });

        it("rejects a 401 with no body as a CloudLogError", async () => {
            fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

            const error = await rejection(new UserApi(fakeLoginApi()).getLogs());

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 401 });
        });

        it.each([
            ["120", 120],
            ["0", 0],
            [" 45 ", 45],
        ])("reads Retry-After %j as %d seconds", async (header, seconds) => {
            fetchMock.mockResolvedValue(
                new Response("Too many requests", { status: 429, headers: { "Retry-After": header } }),
            );

            const error = await rejection(new UserApi(fakeLoginApi()).getLogs());

            expect(error).toMatchObject({ status: 429, retryAfterSeconds: seconds });
        });

        it.each(["soon", "", "abc123"])("treats an invalid Retry-After %j as unknown", async (header) => {
            fetchMock.mockResolvedValue(
                new Response("Too many requests", { status: 429, headers: { "Retry-After": header } }),
            );

            const error = await rejection(new UserApi(fakeLoginApi()).getLogs());

            expect(error).toMatchObject({ status: 429, retryAfterSeconds: null });
        });

        it("treats a missing Retry-After as unknown", async () => {
            fetchMock.mockResolvedValue(new Response("Too many requests", { status: 429 }));

            const error = await rejection(new UserApi(fakeLoginApi()).getLogs());

            expect(error).toMatchObject({ status: 429, retryAfterSeconds: null });
        });

        it("does not call the API without an access token", async () => {
            await expect(new UserApi(fakeLoginApi(null)).getLogs()).rejects.toThrow();
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("downloadLogFile", () => {
        it("GETs the file with the id URL-encoded and returns the exact bytes", async () => {
            const bytes = new Uint8Array([0x48, 0x00, 0xff, 0x80, 0xc3, 0x28, 0x0a, 0xfe]);
            fetchMock.mockResolvedValue(new Response(bytes, { status: 200 }));

            const result = await new UserApi(fakeLoginApi("tok")).downloadLogFile("a/b c?d#e");

            const [url, init] = fetchMock.mock.calls[0];
            expect(String(url)).toBe(`${BASE}/api/logs/a%2Fb%20c%3Fd%23e/file`);
            expect((init?.method ?? "GET").toUpperCase()).toBe("GET");
            expect(headerOf(init, "Authorization")).toBe("Bearer tok");
            expect(result.byteLength).toBe(bytes.length);
            expect(Array.from(new Uint8Array(result))).toEqual(Array.from(bytes));
        });

        it("rejects a missing log with a CloudLogError", async () => {
            fetchMock.mockResolvedValue(new Response("Not found", { status: 404 }));

            const error = await rejection(new UserApi(fakeLoginApi()).downloadLogFile("gone"));

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 404, message: "Not found" });
        });

        it("does not call the API without an access token", async () => {
            await expect(new UserApi(fakeLoginApi(null)).downloadLogFile("log-1")).rejects.toThrow();
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("updateLog", () => {
        it("PUTs the name and description as JSON to the encoded id and returns the log", async () => {
            const updated = { ...sampleLog, name: "Freestyle", description: undefined };
            fetchMock.mockResolvedValue(Response.json(updated));

            const result = await new UserApi(fakeLoginApi("tok")).updateLog("id/1", {
                name: "Freestyle",
                description: null,
            });

            expect(result).toEqual(updated);
            const [url, init] = fetchMock.mock.calls[0];
            expect(String(url)).toBe(`${BASE}/api/logs/id%2F1`);
            expect(init?.method?.toUpperCase()).toBe("PUT");
            expect(headerOf(init, "Authorization")).toBe("Bearer tok");
            expect(headerOf(init, "Content-Type")).toMatch(/^application\/json/);
            expect(JSON.parse(String(init?.body))).toEqual({ name: "Freestyle", description: null });
        });

        it("sends a null description so the server can clear it", async () => {
            fetchMock.mockResolvedValue(Response.json(sampleLog));

            await new UserApi(fakeLoginApi()).updateLog("log-1", { description: null });

            const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
            expect(body).toHaveProperty("description", null);
        });

        it("rejects a bad request with the server text", async () => {
            fetchMock.mockResolvedValue(new Response("Name is too long", { status: 400 }));

            const error = await rejection(new UserApi(fakeLoginApi()).updateLog("log-1", { name: "x" }));

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 400, message: "Name is too long" });
        });

        it("does not call the API without an access token", async () => {
            await expect(new UserApi(fakeLoginApi(null)).updateLog("log-1", { name: "x" })).rejects.toThrow();
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("deleteLog", () => {
        it("DELETEs the encoded id and resolves on a 200 with an empty body", async () => {
            fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

            await expect(new UserApi(fakeLoginApi("tok")).deleteLog("x y/z")).resolves.toBeUndefined();

            const [url, init] = fetchMock.mock.calls[0];
            expect(String(url)).toBe(`${BASE}/api/logs/x%20y%2Fz`);
            expect(init?.method?.toUpperCase()).toBe("DELETE");
            expect(headerOf(init, "Authorization")).toBe("Bearer tok");
        });

        it("resolves on a 200 with an empty string body", async () => {
            fetchMock.mockResolvedValue(new Response("", { status: 200 }));

            await expect(new UserApi(fakeLoginApi()).deleteLog("log-1")).resolves.toBeUndefined();
        });

        it("rejects a failed delete with a CloudLogError", async () => {
            fetchMock.mockResolvedValue(new Response("Not found", { status: 404 }));

            const error = await rejection(new UserApi(fakeLoginApi()).deleteLog("log-1"));

            expect(error).toBeInstanceOf(CloudLogError);
            expect(error).toMatchObject({ status: 404, message: "Not found" });
        });

        it("does not call the API without an access token", async () => {
            await expect(new UserApi(fakeLoginApi(null)).deleteLog("log-1")).rejects.toThrow();
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });
});

type Handler = ((event: ProgressEvent) => void) | null;

class FakeXhr {
    static instances: FakeXhr[] = [];

    method = "";
    url = "";
    headers: Record<string, string> = {};
    responseHeaders: Record<string, string> = {};
    upload: { onprogress: Handler } = { onprogress: null };
    onload: Handler = null;
    onerror: Handler = null;
    onabort: Handler = null;
    ontimeout: Handler = null;
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    sent = false;
    body: unknown = undefined;
    aborted = false;

    constructor() {
        FakeXhr.instances.push(this);
    }

    open(method: string, url: string) {
        this.method = method;
        this.url = url;
        this.readyState = 1;
    }

    setRequestHeader(name: string, value: string) {
        this.headers[name.toLowerCase()] = value;
    }

    getResponseHeader(name: string): string | null {
        return this.responseHeaders[name.toLowerCase()] ?? null;
    }

    getAllResponseHeaders(): string {
        return Object.entries(this.responseHeaders)
            .map(([name, value]) => `${name}: ${value}\r\n`)
            .join("");
    }

    send(body: unknown) {
        this.sent = true;
        this.body = body;
    }

    abort() {
        this.aborted = true;
        this.status = 0;
        this.readyState = 4;
        this.onabort?.(new ProgressEvent("abort"));
    }

    addEventListener() {
        throw new Error("the fake XHR only supports on* handlers");
    }

    progress(loaded: number, total: number, lengthComputable = true) {
        this.upload.onprogress?.(new ProgressEvent("progress", { loaded, total, lengthComputable }));
    }

    respond(status: number, text = "", headers: Record<string, string> = {}, statusText = "") {
        this.status = status;
        this.statusText = statusText;
        this.responseText = text;
        this.readyState = 4;
        this.responseHeaders = Object.fromEntries(
            Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
        );
        this.onload?.(new ProgressEvent("load"));
    }

    fail() {
        this.status = 0;
        this.readyState = 4;
        this.onerror?.(new ProgressEvent("error"));
    }
}

describe("UserApi.uploadLog", () => {
    const MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock\n";
    let fetchMock: Mock<typeof fetch>;

    beforeEach(() => {
        FakeXhr.instances = [];
        fetchMock = vi.fn<typeof fetch>();
        vi.stubGlobal("fetch", fetchMock);
        vi.stubGlobal("XMLHttpRequest", FakeXhr);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    async function sentRequest(): Promise<FakeXhr> {
        await vi.waitFor(() => {
            expect(FakeXhr.instances.at(-1)?.sent).toBe(true);
        });
        return FakeXhr.instances.at(-1) as FakeXhr;
    }

    function blob(): Blob {
        return new Blob([MARKER, "H Data version:2\n"]);
    }

    it("POSTs the log as multipart form data with the bearer token and the chosen file name", async () => {
        const content = blob();
        const upload = new UserApi(fakeLoginApi("tok")).uploadLog(content, "Freestyle session.bbl", {});
        const xhr = await sentRequest();

        expect(xhr.method.toUpperCase()).toBe("POST");
        expect(xhr.url).toBe(`${BASE}/api/logs/file`);
        expect(xhr.headers.authorization).toBe("Bearer tok");
        expect(xhr.headers["content-type"]).toBeUndefined();
        expect(xhr.body).toBeInstanceOf(FormData);

        const file = [...(xhr.body as FormData).values()].find((value) => value instanceof File) as File | undefined;
        expect(file?.name).toBe("Freestyle session.bbl");
        expect(await file?.text()).toBe(await content.text());

        xhr.respond(200, JSON.stringify(sampleLog));
        await expect(upload).resolves.toEqual(sampleLog);
    });

    it("resolves with the existing log when the server reports identical bytes", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "again.bbl", {});
        (await sentRequest()).respond(200, JSON.stringify(sampleLog));

        await expect(upload).resolves.toMatchObject({ id: sampleLog.id });
    });

    it("reports upload progress as a fraction between 0 and 1", async () => {
        const onProgress = vi.fn();
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", { onProgress });
        const xhr = await sentRequest();

        xhr.progress(0, 400);
        xhr.progress(100, 400);
        xhr.progress(400, 400);
        xhr.respond(200, JSON.stringify(sampleLog));
        await upload;

        const fractions = onProgress.mock.calls.map(([fraction]) => fraction as number);
        expect(fractions).toContain(0.25);
        expect(fractions.at(-1)).toBe(1);
        for (const fraction of fractions) {
            expect(Number.isFinite(fraction)).toBe(true);
            expect(fraction).toBeGreaterThanOrEqual(0);
            expect(fraction).toBeLessThanOrEqual(1);
        }
    });

    it("never reports NaN or out-of-range progress when the length is unknown", async () => {
        const onProgress = vi.fn();
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", { onProgress });
        const xhr = await sentRequest();

        xhr.progress(50, 0, false);
        xhr.respond(200, JSON.stringify(sampleLog));
        await upload;

        for (const [fraction] of onProgress.mock.calls) {
            expect(Number.isFinite(fraction)).toBe(true);
            expect(fraction).toBeGreaterThanOrEqual(0);
            expect(fraction).toBeLessThanOrEqual(1);
        }
    });

    it("works without an options argument", async () => {
        const api = new UserApi(fakeLoginApi());
        const upload = (api.uploadLog as (blob: Blob, name: string) => Promise<CloudLog>)(blob(), "log.bbl");
        (await sentRequest()).respond(200, JSON.stringify(sampleLog));

        await expect(upload).resolves.toEqual(sampleLog);
    });

    it.each([
        [400, "Not a blackbox log"],
        [413, "A log is limited to 64 MB"],
        [507, "Log storage is limited to 500 MB, delete old logs"],
        [500, "Internal error"],
    ])("rejects a %d with a CloudLogError carrying the server text", async (status, text) => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(status, text);

        const error = await rejection(upload);

        expect(error).toBeInstanceOf(CloudLogError);
        expect(error).toMatchObject({ status, message: text, retryAfterSeconds: null });
    });

    it("rejects a 401 with no body as a CloudLogError", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(401, "", {}, "Unauthorized");

        const error = await rejection(upload);

        expect(error).toBeInstanceOf(CloudLogError);
        expect(error).toMatchObject({ status: 401 });
    });

    it("does not treat a 3xx or 1xx-like status as success", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(302, "");

        const error = await rejection(upload);

        expect(error).toBeInstanceOf(CloudLogError);
        expect(error).toMatchObject({ status: 302 });
    });

    it("reads Retry-After from a 429 as seconds", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(429, "Too many uploads", { "Retry-After": "1800" });

        const error = await rejection(upload);

        expect(error).toBeInstanceOf(CloudLogError);
        expect(error).toMatchObject({ status: 429, retryAfterSeconds: 1800 });
    });

    it.each([
        ["an invalid", { "Retry-After": "later" }],
        ["a missing", {}],
    ])("treats %s Retry-After on a 429 as unknown", async (_label, headers) => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(429, "Too many uploads", headers);

        const error = await rejection(upload);

        expect(error).toMatchObject({ status: 429, retryAfterSeconds: null });
    });

    it("rejects when the network fails", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).fail();

        await expect(upload).rejects.toBeInstanceOf(Error);
    });

    it("rejects when the server answers 200 with something that is not a log", async () => {
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", {});
        (await sentRequest()).respond(200, "<html>captive portal</html>");

        await expect(upload).rejects.toBeInstanceOf(Error);
    });

    it("aborts the request and rejects with an AbortError when the signal fires", async () => {
        const controller = new AbortController();
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", { signal: controller.signal });
        const xhr = await sentRequest();

        controller.abort();

        const error = await rejection(upload);
        expect(xhr.aborted).toBe(true);
        expect(error).toBeInstanceOf(DOMException);
        expect((error as DOMException).name).toBe("AbortError");
    });

    it("does not send anything when the signal is already aborted", async () => {
        const controller = new AbortController();
        controller.abort();

        const error = await rejection(
            new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", { signal: controller.signal }),
        );

        expect((error as DOMException).name).toBe("AbortError");
        expect(FakeXhr.instances.some((xhr) => xhr.sent)).toBe(false);
    });

    it("does not send anything when aborted while the access token is still being fetched", async () => {
        let releaseToken: (token: string) => void = () => {};
        const loginApi: AccessTokenSource = {
            ...fakeLoginApi(),
            getAccessToken: vi.fn<AccessTokenSource["getAccessToken"]>().mockReturnValue(
                new Promise<string>((resolve) => {
                    releaseToken = resolve;
                }),
            ),
        };
        const controller = new AbortController();
        const upload = new UserApi(loginApi).uploadLog(blob(), "log.bbl", { signal: controller.signal });

        controller.abort();
        releaseToken("tok");

        const error = await rejection(upload);
        expect((error as DOMException).name).toBe("AbortError");
        expect(FakeXhr.instances.some((xhr) => xhr.sent)).toBe(false);
    });

    it("ignores an abort after the upload has finished", async () => {
        const controller = new AbortController();
        const upload = new UserApi(fakeLoginApi()).uploadLog(blob(), "log.bbl", { signal: controller.signal });
        const xhr = await sentRequest();
        xhr.respond(200, JSON.stringify(sampleLog));
        await expect(upload).resolves.toEqual(sampleLog);

        expect(() => controller.abort()).not.toThrow();
        expect(xhr.aborted).toBe(false);
    });

    it("rejects without sending anything when there is no access token", async () => {
        await expect(new UserApi(fakeLoginApi(null)).uploadLog(blob(), "log.bbl", {})).rejects.toThrow();

        expect(FakeXhr.instances.some((xhr) => xhr.sent)).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
