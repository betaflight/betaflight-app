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
import { createPinia, setActivePinia } from "pinia";
import { useFlightControllerStore } from "../../src/stores/fc";
import MSP from "../../src/js/msp";
import { serial } from "../../src/js/serial";
import MspHelper from "../../src/js/msp/MSPHelper";
import MSPCodes from "../../src/js/msp/MSPCodes";
import { readArmed } from "../../src/js/msp/armedState";
import { tabSwitchCleanup } from "../../src/js/tab_adapters";
import { MspCancelledError } from "../../src/js/msp/mspErrors";

const FROM_FC = 0x3e;
const REFUSED = 0x21;

const status = (mode: number) => [125, 0, 0, 0, 0, 0, mode, 0, 0, 0, 0];

function reply(payload: number[], direction = FROM_FC) {
    const body = [payload.length, MSPCodes.MSP_STATUS, ...payload];
    const checksum = body.reduce((acc, byte) => acc ^ byte, 0);
    MSP.read({ data: new Uint8Array([0x24, 0x4d, direction, ...body, checksum]).buffer });
}

describe("readArmed", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.spyOn(serial, "send").mockImplementation(async () => ({ bytesSent: 0 }));
        (serial as unknown as { _protocol: { connected: boolean } })._protocol = { connected: true };
        MSP.state = MSP.decoder_states.IDLE;
        const helper = new MspHelper();
        MSP.listen(helper.process_data.bind(helper));
    });

    afterEach(() => {
        MSP.callbacks_cleanup();
        MSP.clearListeners();
        vi.restoreAllMocks();
    });

    it.each([
        ["armed", 0b001, true],
        ["armed with other modes active", 0b111, true],
        ["disarmed", 0b000, false],
        ["disarmed with other modes active", 0b110, false],
    ])("reads %s from the reply, not from the store", async (_name, mode, armed) => {
        useFlightControllerStore().config.mode = armed ? 0 : 1;
        const read = readArmed();
        reply(status(mode));
        await expect(read).resolves.toBe(armed);
    });

    it("rejects when the FC refuses the request", async () => {
        const read = readArmed();
        reply([], REFUSED);
        await expect(read).rejects.toThrow("did not report whether it is armed");
    });

    it("rejects a reply that ends before the flight mode", async () => {
        const read = readArmed();
        reply(status(0).slice(0, 6));
        await expect(read).rejects.toThrow("Truncated reply");
    });

    it("is cancelled by the cleanup that a disconnect runs", async () => {
        const read = readArmed();
        tabSwitchCleanup(() => undefined);
        await expect(read).rejects.toBeInstanceOf(MspCancelledError);
    });
});
