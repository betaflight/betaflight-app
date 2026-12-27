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

import { computed, ref, watch } from "vue";
import { useTranslation } from "i18next-vue";
import type { CommandResult } from "../js/protocols/mavlink/commands";
import { MAV_RESULT } from "../js/protocols/mavlink/definitions";
import { useMavlinkStore } from "../stores/mavlink";

export interface CommandOutcome {
    ok: boolean;
    text: string;
}

/**
 * Runs vehicle commands and words the flight controller's answer for the user. The outcome shown is the
 * newest command's: an urgent command can be sent while another one waits, and the older one's answer
 * must not be read as the newer one's.
 */
export function useMavlinkCommandOutcome() {
    const { t } = useTranslation();
    const mavlink = useMavlinkStore();
    /** The commands waiting for their answer: Pause or Land can be sent while another one waits. */
    const pending = ref(0);
    const busy = computed(() => pending.value > 0);
    let newest = 0;
    const outcome = ref<CommandOutcome | null>(null);

    // An outcome belongs to the vehicle the command went to; another vehicle taking over clears it.
    watch(
        () => mavlink.vehicleId,
        () => (outcome.value = null),
    );

    function describe(result: CommandResult, unsupportedKey: string): CommandOutcome {
        switch (result.result) {
            case MAV_RESULT.ACCEPTED:
                return { ok: true, text: t("mavlinkResultAccepted") };
            case MAV_RESULT.TEMPORARILY_REJECTED:
                return { ok: false, text: t("mavlinkResultTemporarilyRejected") };
            case MAV_RESULT.UNSUPPORTED:
                return { ok: false, text: t(unsupportedKey) };
            case null:
                return { ok: false, text: t(result.superseded ? "mavlinkResultSuperseded" : "mavlinkResultNoAnswer") };
            default:
                return { ok: false, text: t("mavlinkResultRefused") };
        }
    }

    /**
     * @param unsupportedKey - the message for MAV_RESULT_UNSUPPORTED, when a command has a known reason for it
     */
    async function run(task: () => Promise<CommandResult>, unsupportedKey = "mavlinkResultUnsupported"): Promise<void> {
        pending.value++;
        outcome.value = null;
        const vehicleId = mavlink.vehicleId;
        const call = ++newest;
        try {
            const result = await task();
            // A command cancelled by a vehicle change says nothing about the vehicle now shown.
            if (mavlink.vehicleId === vehicleId && call === newest) {
                outcome.value = describe(result, unsupportedKey);
            }
        } finally {
            pending.value--;
        }
    }

    return { busy, outcome, run };
}
