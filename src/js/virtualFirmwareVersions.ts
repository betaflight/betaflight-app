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

import {
    API_VERSION_1_44,
    API_VERSION_1_45,
    API_VERSION_1_46,
    API_VERSION_1_47,
    API_VERSION_1_48,
} from "./data_storage";

export interface VirtualFirmwareVersion {
    /** MSP API version, the value the device picker stores. */
    value: string;
    label: string;
    /** Version string as firmware reports it, so without the zero-padded month of the label. */
    firmwareVersion: string;
}

/** The firmware versions the virtual flight controller can emulate, newest first. */
export const VIRTUAL_FIRMWARE_VERSIONS: VirtualFirmwareVersion[] = [
    { value: API_VERSION_1_48, label: "MSP: 1.48 | Firmware: 2026.06.*", firmwareVersion: "2026.6.0" },
    { value: API_VERSION_1_47, label: "MSP: 1.47 | Firmware: 2025.12.*", firmwareVersion: "2025.12.0" },
    { value: API_VERSION_1_46, label: "MSP: 1.46 | Firmware: 4.5.*", firmwareVersion: "4.5.0" },
    { value: API_VERSION_1_45, label: "MSP: 1.45 | Firmware: 4.4.*", firmwareVersion: "4.4.0" },
    { value: API_VERSION_1_44, label: "MSP: 1.44 | Firmware: 4.3.*", firmwareVersion: "4.3.0" },
];
