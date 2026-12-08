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
import { effectScope, type EffectScope } from "vue";

vi.mock("@/js/msp", () => ({ default: { disconnect_cleanup: vi.fn() } }));
vi.mock("@/js/serial_backend", () => ({ reinitializeConnection: vi.fn() }));

import { FONT_UPLOAD_OWNER, useOsdFontUpload } from "@/composables/osd/useOsdFontUpload";
import { __resetConnectionManagerForTests, getConnectionManager } from "@/js/connection_manager";

// The OSD font upload holds a child operation lease of the session lease (#5889 task 9, step 3).
describe("useOsdFontUpload lease", () => {
    let scope: EffectScope;
    let upload: ReturnType<typeof useOsdFontUpload>;

    beforeEach(() => {
        __resetConnectionManagerForTests();
        scope = effectScope();
        upload = scope.run(() => useOsdFontUpload())!;
    });

    afterEach(() => {
        scope.stop();
        __resetConnectionManagerForTests();
    });

    it("holds a child lease of the session during the upload, and ends it after", async () => {
        const manager = getConnectionManager();
        const session = manager.acquireSession("serial_backend")!;
        let busyDuring = false;
        let ownerDuring: string | undefined;

        const ran = await upload.runUnderUploadLease(async () => {
            busyDuring = manager.busy.value;
            ownerDuring = manager.operation?.owner;
        });

        expect(ran).toBe(true);
        expect(busyDuring).toBe(true);
        expect(ownerDuring).toBe(FONT_UPLOAD_OWNER);
        expect(manager.busy.value).toBe(false);
        expect(session.released).toBe(false);
    });

    it("ends the lease when the upload throws", async () => {
        const manager = getConnectionManager();
        manager.acquireSession("serial_backend");

        await expect(
            upload.runUnderUploadLease(async () => {
                throw new Error("upload failed");
            }),
        ).rejects.toThrow("upload failed");

        expect(manager.busy.value).toBe(false);
    });

    it("does not run while another operation holds the lease", async () => {
        const manager = getConnectionManager();
        const session = manager.acquireSession("serial_backend")!;
        const other = manager.acquireOperation("other", { parent: session })!;
        const fn = vi.fn(async () => {});

        const ran = await upload.runUnderUploadLease(fn);

        expect(ran).toBe(false);
        expect(fn).not.toHaveBeenCalled();
        expect(manager.operation).toBe(other);
    });

    it("loses its lease when the session drops during the upload", async () => {
        const manager = getConnectionManager();
        manager.acquireSession("serial_backend");
        let finish!: () => void;

        const done = upload.runUnderUploadLease(() => new Promise<void>((resolve) => (finish = resolve)));
        expect(manager.busy.value).toBe(true);

        manager.endSession();
        expect(manager.busy.value).toBe(false);

        // A new operation can start, and the end of the old upload does not end it.
        const next = manager.acquireOperation("firmware_flasher")!;
        finish();
        await done;
        expect(next.released).toBe(false);
        expect(manager.busy.value).toBe(true);
    });

    it("ends the lease when the tab is unmounted during the upload", async () => {
        const manager = getConnectionManager();
        manager.acquireSession("serial_backend");
        let finish!: () => void;

        const done = upload.runUnderUploadLease(() => new Promise<void>((resolve) => (finish = resolve)));
        expect(manager.busy.value).toBe(true);

        scope.stop();
        expect(manager.busy.value).toBe(false);

        finish();
        await done;
    });
});
