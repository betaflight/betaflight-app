<!--
This file is part of Betaflight.

Betaflight is free software. You can redistribute this software
and/or modify this software under the terms of the GNU General
Public License as published by the Free Software Foundation,
either version 3 of the License, or (at your option) any later
version.

Betaflight is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

See the GNU General Public License for more details.

You should have received a copy of the GNU General Public
License along with this software.

If not, see <http://www.gnu.org/licenses/>.
-->
<template>
    <div class="flex flex-col gap-2">
        <p v-if="!mavlink.vehicle" class="text-sm text-muted">{{ $t("mavlinkNotConnected") }}</p>
        <p v-else-if="mavlink.missionUnsupported" class="text-sm text-muted" data-testid="mavlink-mission-unsupported">
            {{ $t("mavlinkMissionUnsupported") }}
        </p>
        <p v-else-if="mission.items === null" class="text-sm text-muted">{{ $t("mavlinkMissionNotRead") }}</p>
        <p v-else-if="mission.items.length === 0" class="text-sm text-muted">{{ $t("mavlinkMissionEmpty") }}</p>
        <table v-else class="text-sm w-full" data-testid="mavlink-mission-items">
            <thead>
                <tr class="text-left text-muted">
                    <th class="pr-2">#</th>
                    <th class="pr-2">{{ $t("mavlinkMissionItem") }}</th>
                    <th class="text-right">{{ $t("mavlinkMissionValue") }}</th>
                </tr>
            </thead>
            <tbody>
                <tr
                    v-for="(item, seq) in mission.items"
                    :key="seq"
                    :class="{ 'font-semibold': seq === mission.currentSeq }"
                    :aria-current="seq === mission.currentSeq ? 'step' : undefined"
                >
                    <td class="pr-2">{{ seq + 1 }}</td>
                    <td class="pr-2">{{ itemLabel(item) }}</td>
                    <td class="text-right">{{ itemValue(item) }}</td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<script setup lang="ts">
import { useTranslation } from "i18next-vue";
import { MAV_CMD } from "@/js/protocols/mavlink/definitions";
import { mavlinkEnumName } from "@/js/protocols/mavlink/enumName";
import type { MissionItem } from "@/js/protocols/mavlink/missionItems";
import { useMavlinkStore } from "@/stores/mavlink";
import { useMavlinkMissionStore } from "@/stores/mavlinkMission";

/** The vehicle's mission as last read, shown in the Plan and the Fly view. */
const { t } = useTranslation();
const mavlink = useMavlinkStore();
const mission = useMavlinkMissionStore();

const LABELS: Record<number, string> = {
    [MAV_CMD.NAV_LOITER_TIME]: "flightPlanTypeHold",
    [MAV_CMD.NAV_LOITER_TURNS]: "mavlinkMissionOrbit",
    [MAV_CMD.NAV_LOITER_UNLIM]: "flightPlanTypeHold",
    [MAV_CMD.NAV_LAND]: "flightPlanTypeLand",
    [MAV_CMD.NAV_TAKEOFF]: "flightPlanTypeTakeoff",
    [MAV_CMD.NAV_CONTINUE_AND_CHANGE_ALT]: "flightPlanTypeAltChange",
    [MAV_CMD.NAV_DELAY]: "flightPlanTypeDelay",
    [MAV_CMD.DO_CHANGE_SPEED]: "mavlinkMissionSpeed",
};

function itemLabel(item: MissionItem): string {
    if (item.command === MAV_CMD.NAV_WAYPOINT) {
        // Firmware without mission ids reads every waypoint back as flyover, so it can't be told apart.
        if (mission.loadedMissionId === 0) {
            return t("mavlinkMissionWaypoint");
        }
        return t(item.param3 > 0 ? "flightPlanTypeFlyby" : "flightPlanTypeFlyover");
    }
    const key = LABELS[item.command];
    return key ? t(key) : mavlinkEnumName(MAV_CMD, item.command);
}

function itemValue(item: MissionItem): string {
    switch (item.command) {
        // NAV_SET_YAW_SPEED's param2 is a vehicle speed too.
        case MAV_CMD.DO_CHANGE_SPEED:
        case MAV_CMD.NAV_SET_YAW_SPEED:
            return t("mavlinkMissionSpeedValue", { speed: item.param2.toFixed(1) });
        case MAV_CMD.NAV_DELAY:
            return t("mavlinkMissionSeconds", { seconds: item.param1.toFixed(0) });
        default:
            return t("mavlinkMissionAltitude", { altitude: item.z.toFixed(1) });
    }
}
</script>
