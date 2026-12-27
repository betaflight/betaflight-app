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

/** The Flight Plan tab's shared plan, as the read store sees it. */
const flightPlan = vi.hoisted(() => ({ waypoints: [] as unknown[], replacePlan: null as unknown }));
vi.mock("../../src/composables/useFlightPlan", () => ({
    useFlightPlan: () => ({
        waypoints: {
            get value() {
                return flightPlan.waypoints;
            },
        },
        replacePlan: (waypoints: unknown[]) => (flightPlan.replacePlan as (w: unknown[]) => void)(waypoints),
    }),
}));

import type { SerialProtocol } from "../../src/js/serial";
import { MAV_CMD, MAV_FRAME } from "../../src/js/protocols/mavlink/definitions";
import { planToMissionItems, type PlanWaypoint } from "../../src/js/protocols/mavlink/missionItems";
import { useMavlinkStore } from "../../src/stores/mavlink";
import { useMavlinkMissionStore } from "../../src/stores/mavlinkMission";
import { useMavlinkPlanReadStore } from "../../src/stores/mavlinkPlanRead";
import { FakeTransport, FakeVehicle, vehicleHeartbeat } from "./mavlinkFakes";

const wp = (overrides: Partial<PlanWaypoint> = {}): PlanWaypoint => ({
    latitude: -33.85,
    longitude: 151.21,
    altitude: 400,
    speed: 10,
    type: "flyover",
    duration: 0,
    pattern: "none",
    ...overrides,
});

describe("useMavlinkPlanReadStore", () => {
    let transport: FakeTransport;
    let vehicle: FakeVehicle;
    let mavlink: ReturnType<typeof useMavlinkStore>;
    let mission: ReturnType<typeof useMavlinkMissionStore>;
    let planRead: ReturnType<typeof useMavlinkPlanReadStore>;
    let replacePlan: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        setActivePinia(createPinia());
        flightPlan.waypoints = [];
        replacePlan = vi.fn((waypoints: unknown[]) => (flightPlan.waypoints = waypoints));
        flightPlan.replacePlan = replacePlan;
        transport = new FakeTransport();
        vehicle = new FakeVehicle([]);
        vehicle.deliver = (bytes) => transport.receive(bytes);
        transport.send.mockImplementation(async (data: Uint8Array) => {
            vehicle.accept(data);
            return { bytesSent: data.length };
        });
        mavlink = useMavlinkStore();
        mavlink.setLinkOptions({
            heartbeatIntervalMs: 0,
            createTransport: () => transport as unknown as SerialProtocol,
        });
        mission = useMavlinkMissionStore();
        planRead = useMavlinkPlanReadStore();
        await mavlink.connect("tcp://127.0.0.1:5762");
        transport.receive(vehicleHeartbeat());
        vehicle.mission = planToMissionItems([wp(), wp({ type: "land", altitude: 0 })]).items;
    });

    afterEach(async () => {
        vi.useRealTimers();
        await mavlink.disconnect();
    });

    it("reads the mission into an empty editor without a question, and says so", async () => {
        await planRead.readIntoEditor();
        expect(replacePlan).toHaveBeenCalledOnce();
        expect(replacePlan.mock.calls[0][0].map((w: PlanWaypoint) => w.type)).toEqual(["flyover", "land"]);
        expect(planRead.question).toBeNull();
        expect(planRead.loaded?.waypoints).toHaveLength(2);

        planRead.dismiss();
        expect(planRead.loaded).toBeNull();
    });

    it("never replaces waypoints without the user's answer", async () => {
        flightPlan.waypoints = [wp()];
        await planRead.readIntoEditor();
        expect(replacePlan).not.toHaveBeenCalled();
        expect(planRead.question?.waypoints).toHaveLength(2);

        planRead.cancel();
        expect(planRead.question).toBeNull();
        expect(replacePlan).not.toHaveBeenCalled();

        await planRead.readIntoEditor();
        planRead.confirm();
        expect(replacePlan).toHaveBeenCalledOnce();
        expect(planRead.question).toBeNull();
        expect(planRead.loaded?.waypoints).toHaveLength(2);
    });

    it("lists the items it could not read, and loads the others", async () => {
        const [waypoint] = vehicle.mission.filter((it) => it.command === MAV_CMD.NAV_WAYPOINT);
        vehicle.mission = [waypoint, { ...waypoint, frame: MAV_FRAME.GLOBAL_RELATIVE_ALT }];
        await planRead.readIntoEditor();
        expect(replacePlan.mock.calls[0][0]).toHaveLength(1);
        expect(planRead.loaded?.unreadable).toEqual([
            { item: 1, command: MAV_CMD.NAV_WAYPOINT, frame: MAV_FRAME.GLOBAL_RELATIVE_ALT, kind: "frame" },
        ]);
    });

    it("changes nothing when the read fails", async () => {
        vi.useFakeTimers();
        vehicle.ignore.MISSION_REQUEST_LIST = 100;
        const read = planRead.readIntoEditor();
        for (let elapsed = 0; elapsed < 60_000; elapsed += 1000) {
            await vi.advanceTimersByTimeAsync(1000);
            transport.receive(vehicleHeartbeat());
        }
        await read;
        expect(mission.readFailed).toBe(true);
        expect(replacePlan).not.toHaveBeenCalled();
        expect(planRead.question).toBeNull();
        expect(planRead.loaded).toBeNull();
    });

    it("withdraws the question when another vehicle takes over the link", async () => {
        vi.useFakeTimers();
        flightPlan.waypoints = [wp()];
        await planRead.readIntoEditor();
        expect(planRead.question).not.toBeNull();

        await vi.advanceTimersByTimeAsync(3000);
        transport.receive(vehicleHeartbeat({ sysid: 2 }));
        expect(planRead.question).toBeNull();
        planRead.confirm();
        expect(replacePlan).not.toHaveBeenCalled();
    });

    describe("the first load", () => {
        it("loads a vehicle's mission into an empty editor once", async () => {
            planRead.considerFirstLoad(false);
            expect(replacePlan).not.toHaveBeenCalled();

            await mission.download();
            planRead.considerFirstLoad(false);
            expect(replacePlan).toHaveBeenCalledOnce();
            expect(planRead.loaded?.waypoints).toHaveLength(2);

            // The user clears the editor; a later read updates Fly only.
            flightPlan.waypoints = [];
            await mission.download();
            planRead.considerFirstLoad(false);
            expect(replacePlan).toHaveBeenCalledOnce();
        });

        it("leaves the editor alone when it has waypoints, also after they are gone", async () => {
            flightPlan.waypoints = [wp()];
            await mission.download();
            planRead.considerFirstLoad(false);
            flightPlan.waypoints = [];
            planRead.considerFirstLoad(false);
            expect(replacePlan).not.toHaveBeenCalled();
            expect(planRead.question).toBeNull();
        });

        it("leaves the editor to MSP when that is connected", async () => {
            await mission.download();
            planRead.considerFirstLoad(true);
            planRead.considerFirstLoad(false);
            expect(replacePlan).not.toHaveBeenCalled();
        });

        it("loads nothing, and says nothing, for a vehicle without a mission", async () => {
            vehicle.mission = [];
            await mission.download();
            planRead.considerFirstLoad(false);
            expect(replacePlan).not.toHaveBeenCalled();
            expect(planRead.loaded).toBeNull();
        });

        it("does not follow a read the user asked for and declined", async () => {
            flightPlan.waypoints = [wp()];
            await planRead.readIntoEditor();
            planRead.cancel();
            flightPlan.waypoints = [];
            planRead.considerFirstLoad(false);
            expect(replacePlan).not.toHaveBeenCalled();
        });

        it("considers another vehicle's mission anew", async () => {
            vi.useFakeTimers();
            await mission.download();
            planRead.considerFirstLoad(false);
            flightPlan.waypoints = [];

            await vi.advanceTimersByTimeAsync(3000);
            transport.receive(vehicleHeartbeat({ sysid: 2 }));
            planRead.considerFirstLoad(false);
            expect(replacePlan).toHaveBeenCalledOnce();
            // Its mission, once read.
            mission.items = planToMissionItems([wp()]).items;
            planRead.considerFirstLoad(false);
            expect(replacePlan).toHaveBeenCalledTimes(2);
            expect(planRead.loaded?.waypoints).toHaveLength(1);
        });
    });
});
