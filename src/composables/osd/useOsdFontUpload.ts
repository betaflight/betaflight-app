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

import { onScopeDispose } from "vue";
import MSP from "@/js/msp";
import { reinitializeConnection } from "@/js/serial_backend";
import { getConnectionManager, type Lease } from "@/js/connection_manager";

/** The owner name of the font upload lease. */
export const FONT_UPLOAD_OWNER = "osd_font_upload";

/** MSP side of the OSD tab's font upload: its lease, and what has to happen once the font is on the FC. */
export function useOsdFontUpload() {
    // The lease of the upload in progress, or null.
    let uploadLease: Lease | null = null;

    /**
     * Runs the font upload under an operation lease: a child lease of the session lease. The lease
     * blocks tab switching and disconnect during the upload. It ends when the upload ends (also
     * when it throws), or when the session ends.
     * @param upload - the upload
     * @returns false when another operation holds the lease (the upload did not run)
     */
    const runUnderUploadLease = async (upload: () => Promise<void>): Promise<boolean> => {
        const manager = getConnectionManager();
        const result = await manager.withLease(
            FONT_UPLOAD_OWNER,
            async (lease) => {
                uploadLease = lease;
                try {
                    await upload();
                } finally {
                    uploadLease = null;
                }
            },
            { parent: manager.session ?? undefined },
        );
        return result.acquired;
    };

    // Backstop: the session end releases the lease first, so this normally does nothing.
    onScopeDispose(() => uploadLease?.release());

    /** Reboot the FC so it applies the font it has just received. */
    const rebootAfterFontUpload = () => {
        // Reset MSP parser state and flush pending callbacks to prevent
        // CRC errors from residual serial data before the reboot command.
        MSP.disconnect_cleanup();
        // Reboot FC to apply the new font — reinitializeConnection sends
        // MSP_REBOOT (fire-and-forget) and sets rebootTimestamp so the
        // serial backend auto-reconnects after the device comes back.
        reinitializeConnection();
    };

    return { runUnderUploadLease, rebootAfterFontUpload };
}
