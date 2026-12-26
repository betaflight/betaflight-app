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

/** Every blackbox log, and every session in a multi-session log, starts with this line. */
export const BLACKBOX_LOG_MARKER = "H Product:Blackbox flight data recorder by Nicholas Sherlock";

/** True when the file starts with the blackbox log marker, as the user API requires. */
export async function startsWithBlackboxMarker(file: Blob): Promise<boolean> {
    const head = new Uint8Array(await file.slice(0, BLACKBOX_LOG_MARKER.length).arrayBuffer());
    return new TextDecoder("latin1").decode(head) === BLACKBOX_LOG_MARKER;
}
