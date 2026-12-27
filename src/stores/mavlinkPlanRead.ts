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

import { defineStore } from "pinia";
import { shallowRef, watch } from "vue";
import { useFlightPlan } from "../composables/useFlightPlan";
import type { MissionUnreadable, PlanWaypoint } from "../js/protocols/mavlink/missionItems";
import { useMavlinkStore } from "./mavlink";
import { useMavlinkMissionStore } from "./mavlinkMission";

/** A mission read from the vehicle, as the editor would take it. */
export interface PlanRead {
    waypoints: PlanWaypoint[];
    /** Items left out because they could not be read. */
    unreadable: MissionUnreadable[];
}

/**
 * Reads the vehicle's mission into the Flight Plan tab's editor. This is where the MAVLink mission and the
 * local plan meet: the plan itself knows nothing of MAVLink.
 */
export const useMavlinkPlanReadStore = defineStore("mavlinkPlanRead", () => {
    const mavlink = useMavlinkStore();
    const mission = useMavlinkMissionStore();
    const plan = useFlightPlan();

    /** A read that waits for the user's answer, because the editor has waypoints. */
    const question = shallowRef<PlanRead | null>(null);
    /** The last read that went into the editor, for the notice in Plan. */
    const loaded = shallowRef<PlanRead | null>(null);
    /** The vehicle whose first mission was considered for the automatic load. */
    let consideredFor: number | null = null;

    // A question is about one vehicle's mission; another vehicle taking over, or the link closing, withdraws it.
    watch(
        () => (mavlink.vehicle ? mavlink.vehicleId : null),
        () => (question.value = null),
        { flush: "sync" },
    );

    function apply(read: PlanRead): void {
        plan.replacePlan(read.waypoints);
        loaded.value = read;
    }

    /** The Read action: reads the mission, then loads it, asking first when that replaces waypoints. */
    async function readIntoEditor(): Promise<void> {
        const vehicleId = mavlink.vehicleId;
        question.value = null;
        if (!(await mission.download()) || mavlink.vehicleId !== vehicleId) {
            return;
        }
        const read = mission.itemsAsPlan();
        if (!read) {
            return;
        }
        // The user has seen this vehicle's mission: no automatic load follows.
        consideredFor = vehicleId;
        if (plan.waypoints.value.length > 0) {
            question.value = read;
        } else {
            apply(read);
        }
    }

    function confirm(): void {
        const read = question.value;
        question.value = null;
        if (read) {
            apply(read);
        }
    }

    function cancel(): void {
        question.value = null;
    }

    function dismiss(): void {
        loaded.value = null;
    }

    /**
     * Loads a vehicle's mission into the editor once, when the vehicle's first read is there, the editor is
     * empty and MSP is not connected (with MSP, the tab loads the plan from the flight controller itself).
     * Call it when a read completes and when the local plan has loaded. Later reads update Fly only.
     */
    function considerFirstLoad(mspConnected: boolean): void {
        if (!mavlink.vehicle || mission.items === null || consideredFor === mavlink.vehicleId) {
            return;
        }
        consideredFor = mavlink.vehicleId;
        const read = mission.itemsAsPlan();
        if (mspConnected || plan.waypoints.value.length > 0 || !read || mission.items.length === 0) {
            return;
        }
        apply(read);
    }

    return { question, loaded, readIntoEditor, confirm, cancel, dismiss, considerFirstLoad };
});
