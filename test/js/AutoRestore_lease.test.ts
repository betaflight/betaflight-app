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

// The restore opens and closes the link through the lease that the flasher tab gives it (#5889 task 9).

vi.mock("../../src/js/serial", async () => {
    const serial = {
        connected: false,
        connect: vi.fn(async (): Promise<boolean | undefined> => false),
        disconnect: vi.fn(async () => true),
        cancelPendingOpen: vi.fn(),
        refuseConnect: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    };
    return (await import("./leaseLinkMock")).serialModule(serial);
});
vi.mock("../../src/js/gui_log", () => ({ gui_log: vi.fn() }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));
vi.mock("../../src/js/msp", () => ({ default: { clearListeners: vi.fn(), disconnect_cleanup: vi.fn() } }));
vi.mock("../../src/js/msp/MSPHelper", () => ({ mspHelper: { process_data: vi.fn() } }));
vi.mock("../../src/js/timers", () => ({ addTimeout: vi.fn(), removeTimeout: vi.fn() }));

import { createPinia, setActivePinia } from "pinia";
import { serial } from "../../src/js/serial";
import { addTimeout } from "../../src/js/timers";
import { useDevicesStore } from "../../src/stores/devices";
import AutoRestore from "../../src/js/utils/AutoRestore";
import { getConnectionManager } from "../../src/stores/connectionInstances";

const SERIAL_1 = { type: "serial", id: "serial_1" } as const;

describe("AutoRestore — the link of the restore lease", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        useDevicesStore().select(SERIAL_1);
    });

    it("opens the link through its lease, and closes it when the open fails", async () => {
        const lease = getConnectionManager().acquireOperation("backup_restore")!;
        const callback = vi.fn();

        await AutoRestore.execute(lease, ["defaults nosave"], callback);

        expect(serial.connect).toHaveBeenCalledWith(SERIAL_1, { baudRate: 115200 }, undefined);
        expect(serial.disconnect).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    });

    it("does not open the link when its lease has ended", async () => {
        const lease = getConnectionManager().acquireOperation("backup_restore")!;
        lease.release();
        const callback = vi.fn();

        await AutoRestore.execute(lease, ["defaults nosave"], callback);

        expect(serial.connect).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    });

    it("does not close the link of the owner that holds it after the restore lease ended", async () => {
        const lease = getConnectionManager().acquireOperation("backup_restore")!;
        lease.release();
        getConnectionManager().acquireOperation("firmware_flasher");

        await AutoRestore.execute(lease, ["defaults nosave"], vi.fn());

        expect(serial.disconnect).not.toHaveBeenCalled();
    });

    it("waits for the connect event when the connect resolves with no value (WebSocket)", async () => {
        vi.mocked(serial.connect).mockResolvedValueOnce(undefined);
        const lease = getConnectionManager().acquireOperation("backup_restore")!;
        const callback = vi.fn();

        await AutoRestore.execute(lease, ["defaults nosave"], callback);

        expect(callback).not.toHaveBeenCalled();
        expect(serial.disconnect).not.toHaveBeenCalled();

        // End the restore, so that the next test starts with no restore in progress.
        AutoRestore._cleanup(false, null);
        lease.release();
    });

    it("gives up an open that does not end in time and ends the restore", async () => {
        // An open that waits for ever for a previous close that does not end.
        vi.mocked(serial.connect).mockReturnValueOnce(new Promise(() => {}));
        const lease = getConnectionManager().acquireOperation("backup_restore")!;
        const callback = vi.fn();

        void AutoRestore.execute(lease, ["defaults nosave"], callback);
        await vi.waitFor(() => expect(serial.connect).toHaveBeenCalled());

        expect(addTimeout).toHaveBeenCalledWith("msp_restore_timeout", expect.any(Function), 10000);
        const onTimeout = vi.mocked(addTimeout).mock.calls[0][1];
        onTimeout();

        expect(serial.cancelPendingOpen).toHaveBeenCalledTimes(1);
        expect(serial.disconnect).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
        lease.release();
    });
});
