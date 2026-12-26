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

import semver from "semver";
import MSP from "@/js/msp";
import MSPCodes, { MSP2TextType } from "@/js/msp/MSPCodes";
import { mspHelper } from "@/js/msp/MSPHelper";
import { API_VERSION_1_45, API_VERSION_1_47, API_VERSION_1_49, API_VERSION_1_50 } from "@/js/data_storage";
import { useFlightControllerStore } from "@/stores/fc";
import type { MspResponse } from "@/js/msp";

/** `fcStore.copyProfile.type`: which kind of profile MSP_COPY_PROFILE copies. */
export enum CopyProfileType {
    PID = 0,
    RATE = 1,
    PSAS = 2,
}

/** Rate profiles share MSP_SELECT_SETTING with PID profiles; the high bit marks a rate profile. */
const RATE_PROFILE_SELECT_FLAG = 128;

/** PSAS profiles share MSP_SELECT_SETTING with PID profiles; bit 5 (32) marks a PSAS profile. */
const PSAS_PROFILE_SELECT_FLAG = 32;

const hasWing = () => {
    const fcStore = useFlightControllerStore();
    return semver.gte(fcStore.config.apiVersion, API_VERSION_1_49) && fcStore.config.buildOptions.includes("USE_WING");
};

const hasPSAS = () => {
    const fcStore = useFlightControllerStore();
    return semver.gte(fcStore.config.apiVersion, API_VERSION_1_50) && fcStore.config.buildOptions.includes("USE_PSAS");
};

/**
 * Throws when the firmware rejected the request. Firmware signals rejection with MSP_RESULT_ERROR,
 * which mspSerialEncode encodes as '!' in the reply header; the MSP decoder maps that to
 * `response.unsupported` and MSP.promise() resolves with it rather than rejecting.
 */
function assertMspOk(response: MspResponse | undefined, label: string) {
    if (!response) {
        throw new Error(`${label}: no response from FC`);
    }
    if (response.unsupported) {
        throw new Error(`${label}: rejected by firmware`);
    }
}

/** Throws when the FC's live profile diverged from the one the tab displays. */
function assertProfileMatches(live: number, displayed: number | undefined, label: string) {
    if (displayed !== undefined && live !== displayed) {
        throw new Error(
            `${label} profile mismatch: FC is on ${live}, ` +
                `UI shows ${displayed}. Save refused to avoid writing to the wrong profile.`,
        );
    }
}

/**
 * Copy the displayed profile's name into the live key (the text encoder reads the live key),
 * then send the MSP2_SET_TEXT request for it.
 */
async function sendProfileName(
    names: Record<number, string> | undefined,
    liveProfile: number,
    displayedProfile: number | undefined,
    textType: MSP2TextType,
) {
    if (!names) {
        return;
    }
    const key = displayedProfile ?? liveProfile;
    names[liveProfile] = names[key] ?? "";
    const response = await MSP.promise(MSPCodes.MSP2_SET_TEXT, mspHelper.crunch(MSPCodes.MSP2_SET_TEXT, textType));
    assertMspOk(response, `MSP2_SET_TEXT(${textType})`);
}

/**
 * MSP traffic for the PID Tuning tab: loading and writing the PID / rates / filter config, and the
 * profile commands (select, copy, reset). Every reply lands in FC; the tab keeps the UI state, the
 * dirty baselines and the useSaving / useReboot wrapping.
 */
export function usePidTuningMsp() {
    const fcStore = useFlightControllerStore();

    /** Fetch everything the tab and its sub-tabs render from, gated on what the FC's API supports. */
    const loadPidTuningData = async () => {
        await MSP.promise(MSPCodes.MSP_PIDNAMES);
        await MSP.promise(MSPCodes.MSP_PID);
        await MSP.promise(MSPCodes.MSP_PID_ADVANCED);
        await MSP.promise(MSPCodes.MSP_RC_TUNING);
        await MSP.promise(MSPCodes.MSP_FILTER_CONFIG);
        await MSP.promise(MSPCodes.MSP_RC_DEADBAND);
        await MSP.promise(MSPCodes.MSP_MOTOR_CONFIG);

        // Profile names (API 1.45+)
        if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_45)) {
            await MSP.promise(
                MSPCodes.MSP2_GET_TEXT,
                mspHelper.crunch(MSPCodes.MSP2_GET_TEXT, MSP2TextType.PID_PROFILE_NAME),
            );
            await MSP.promise(
                MSPCodes.MSP2_GET_TEXT,
                mspHelper.crunch(MSPCodes.MSP2_GET_TEXT, MSP2TextType.RATE_PROFILE_NAME),
            );
        }

        // Status EX (API 1.47+)
        if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_47)) {
            await MSP.promise(MSPCodes.MSP_STATUS_EX);
        }

        await MSP.promise(MSPCodes.MSP_SIMPLIFIED_TUNING);
        await MSP.promise(MSPCodes.MSP_ADVANCED_CONFIG);
        await MSP.promise(MSPCodes.MSP_MIXER_CONFIG);

        // Wing config (API 1.49+, WING build)
        if (hasWing()) {
            await MSP.promise(MSPCodes.MSP_WING);
        }

        // Plane SAS
        if (hasPSAS()) {
            const nameResponse = await MSP.promise(
                MSPCodes.MSP2_GET_TEXT,
                mspHelper.crunch(MSPCodes.MSP2_GET_TEXT, MSP2TextType.PSAS_PROFILE_NAME),
            );
            assertMspOk(nameResponse, "MSP2_GET_TEXT(PSAS_PROFILE_NAME)");
            const configResponse = await MSP.promise(MSPCodes.MSP_PSAS_CONFIG);
            assertMspOk(configResponse, "MSP_PSAS_CONFIG");
        }
    };

    async function savePsasConfig(psasProfile?: number) {
        // A TX-driven profile switch while edits are pending leaves the tab showing the
        // old profile (syncProfileFromFc bails on hasEdits). Writing now would land the
        // displayed data in the newly active profile. Refuse unless the caller proves the
        // displayed profile still matches the FC's live one.
        if (psasProfile !== undefined && fcStore.config.psasProfile !== psasProfile) {
            throw new Error(
                `PSAS profile mismatch: FC is on ${fcStore.config.psasProfile}, ` +
                    `UI shows ${psasProfile}. Save refused to avoid writing to the wrong profile.`,
            );
        }
        const configResponse = await MSP.promise(
            MSPCodes.MSP_SET_PSAS_CONFIG,
            mspHelper.crunch(MSPCodes.MSP_SET_PSAS_CONFIG),
        );
        assertMspOk(configResponse, "MSP_SET_PSAS_CONFIG");
        if (fcStore.config.psasProfileNames) {
            // Re-check after the config write: the FC can switch profiles during that round
            // trip too. If it did, do not copy or send the name — it would overwrite the new
            // profile's name and then be persisted to EEPROM. Report the mismatch instead.
            if (psasProfile !== undefined && fcStore.config.psasProfile !== psasProfile) {
                throw new Error(
                    `PSAS profile changed during save: FC is on ${fcStore.config.psasProfile}, ` +
                        `UI shows ${psasProfile}. The PSAS name was not written to avoid ` +
                        `overwriting the new profile's name.`,
                );
            }
            // The text encoder reads the live key, so make sure it holds the displayed
            // profile's name. The check above guarantees live === displayed here, making
            // this a no-op in the normal path.
            const nameKey = psasProfile ?? fcStore.config.psasProfile;
            fcStore.config.psasProfileNames[fcStore.config.psasProfile] =
                fcStore.config.psasProfileNames[nameKey] ?? "";
            const nameResponse = await MSP.promise(
                MSPCodes.MSP2_SET_TEXT,
                mspHelper.crunch(MSPCodes.MSP2_SET_TEXT, MSP2TextType.PSAS_PROFILE_NAME),
            );
            assertMspOk(nameResponse, "MSP2_SET_TEXT(PSAS_PROFILE_NAME)");
        }
    }

    /**
     * Write the tab's config to the FC (RAM only; the caller persists to EEPROM). Profile names are
     * sent from fcStore.config, so the caller mirrors its inputs there first.
     */
    const writePidTuningConfig = async (displayed?: {
        profile?: number;
        rateProfile?: number;
        psasProfile?: number;
    }) => {
        // Save PIDs
        await MSP.promise(MSPCodes.MSP_SET_PID, mspHelper.crunch(MSPCodes.MSP_SET_PID));

        // Save advanced tuning
        await MSP.promise(MSPCodes.MSP_SET_PID_ADVANCED, mspHelper.crunch(MSPCodes.MSP_SET_PID_ADVANCED));

        // Save RC tuning
        await MSP.promise(MSPCodes.MSP_SET_RC_TUNING, mspHelper.crunch(MSPCodes.MSP_SET_RC_TUNING));

        // Save filter config
        await MSP.promise(MSPCodes.MSP_SET_FILTER_CONFIG, mspHelper.crunch(MSPCodes.MSP_SET_FILTER_CONFIG));

        // Save simplified tuning (sliders)
        await MSP.promise(MSPCodes.MSP_SET_SIMPLIFIED_TUNING, mspHelper.crunch(MSPCodes.MSP_SET_SIMPLIFIED_TUNING));

        // Save profile names to firmware (API 1.45+)
        if (semver.gte(fcStore.config.apiVersion, API_VERSION_1_45)) {
            // Same guard as PSAS: if the FC's live profile diverged from the one the tab
            // displays (e.g. a TX switch while edits are pending), refuse rather than write the
            // displayed name into the newly active profile. The text encoder reads the live key,
            // so copy the displayed name there only after the check passes.
            assertProfileMatches(fcStore.config.profile, displayed?.profile, "PID");
            assertProfileMatches(fcStore.config.rateProfile, displayed?.rateProfile, "Rate");

            await sendProfileName(
                fcStore.config.pidProfileNames,
                fcStore.config.profile,
                displayed?.profile,
                MSP2TextType.PID_PROFILE_NAME,
            );

            // The FC can switch rate profiles while the PID-name request above is pending.
            assertProfileMatches(fcStore.config.rateProfile, displayed?.rateProfile, "Rate");
            await sendProfileName(
                fcStore.config.rateProfileNames,
                fcStore.config.rateProfile,
                displayed?.rateProfile,
                MSP2TextType.RATE_PROFILE_NAME,
            );
        }

        // Save Wing config (API 1.49+, WING build)
        if (hasWing()) {
            await MSP.promise(MSPCodes.MSP_SET_WING, mspHelper.crunch(MSPCodes.MSP_SET_WING));
        }

        // Plane SAS
        if (hasPSAS()) {
            await savePsasConfig(displayed?.psasProfile);
        }
    };

    /** Switch the FC to another PID profile. */
    const selectPidProfile = (profile: number) => MSP.promise(MSPCodes.MSP_SELECT_SETTING, [profile]);

    /** Switch the FC to another rate profile. */
    const selectRateProfile = (rateProfile: number) =>
        MSP.promise(MSPCodes.MSP_SELECT_SETTING, [rateProfile | RATE_PROFILE_SELECT_FLAG]);

    /** Copy one PID or rate profile over another, in the FC's RAM. */
    const copyProfile = async (type: CopyProfileType, srcProfile: number, dstProfile: number) => {
        fcStore.copyProfile = fcStore.copyProfile || {};
        fcStore.copyProfile.type = type;
        fcStore.copyProfile.srcProfile = srcProfile;
        fcStore.copyProfile.dstProfile = dstProfile;

        const response = await MSP.promise(MSPCodes.MSP_COPY_PROFILE, mspHelper.crunch(MSPCodes.MSP_COPY_PROFILE));
        if (type === CopyProfileType.PSAS) {
            assertMspOk(response, "MSP_COPY_PROFILE(PSAS)");
        }
    };

    /** Reset the active PID profile to defaults, in the FC's RAM. */
    const resetPidProfile = () => MSP.promise(MSPCodes.MSP_SET_RESET_CURR_PID);

    /** Switch the FC to another PSAS profile. */
    const selectPsasProfile = async (psasProfile: number) => {
        const response = await MSP.promise(MSPCodes.MSP_SELECT_SETTING, [psasProfile | PSAS_PROFILE_SELECT_FLAG]);
        assertMspOk(response, "MSP_SELECT_SETTING(PSAS)");
    };

    /** Reset the active PSAS profile to defaults, in the FC's RAM. */
    const resetPsasProfile = async () => {
        const response = await MSP.promise(MSPCodes.MSP_SET_RESET_CURR_PSAS);
        assertMspOk(response, "MSP_SET_RESET_CURR_PSAS");
    };

    return {
        loadPidTuningData,
        writePidTuningConfig,
        selectPidProfile,
        selectRateProfile,
        copyProfile,
        resetPidProfile,
        selectPsasProfile,
        resetPsasProfile,
    };
}
