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

import { FEET_TO_CM, KNOTS_TO_CMS, MINUTES_TO_DECISECONDS, MIN_ALTITUDE_FT } from "../../flight_plan_limits";
import { MAV_CMD, MAV_FRAME, SPEED_TYPE } from "./definitions";

/** The MISSION_ITEM_INT fields a mission is made of. x and y are degrees * 1e7. */
export interface MissionItem {
    command: number;
    frame: number;
    param1: number;
    param2: number;
    param3: number;
    param4: number;
    x: number;
    y: number;
    /** Metres in `frame`. */
    z: number;
}

/** A Flight Plan tab waypoint, in that tab's units (see useFlightPlan). */
/** Waypoint types that change how the next leg is flown and fly none themselves (flight_plan_nav.c). */
const MODIFIER_TYPES = new Set(["alt_change", "delay", "yaw_rate"]);

export interface PlanWaypoint {
    latitude: number;
    longitude: number;
    /** Feet AMSL. */
    altitude: number;
    /** Knots; degrees per second for yaw_rate. */
    speed: number;
    type: string;
    /** Minutes. */
    duration: number;
    pattern: string;
    /** Climb and descent rate in cm/s; 0 or absent is the firmware's default. */
    vertRate?: number;
    /** The firmware's yaw behaviour by its CLI name; DEFAULT or absent is its default. */
    yawBehaviour?: string;
}

/** What the firmware's orbit timing depends on, from its settings (WP_HOLD_RADIUS, AP_MAX_VEL). */
export interface OrbitSettings {
    holdRadiusCm: number;
    maxVelocityCmS: number;
}

/** Firmware defaults, used when the settings have not been read. */
export const DEFAULT_ORBIT_SETTINGS: OrbitSettings = { holdRadiusCm: 200, maxVelocityCmS: 500 };

/** Something the conversion could not carry, by the plan's waypoint position (0-based). */
export interface MissionLoss {
    waypoint: number;
    kind: "figure8" | "wingOrbit" | "orbitSettings" | "stationDuration" | "yaw_rate" | "vertRate" | "yawBehaviour";
}

/** What the conversion between a plan and mission items depends on for one vehicle. */
export interface MissionConversionOptions {
    /** The firmware's orbit timing; its defaults when not given. */
    orbit?: OrbitSettings;
    /** False when `orbit` was not read from the vehicle, so an orbit's turns would be a guess. */
    orbitKnown?: boolean;
    fixedWing?: boolean;
}

// flight/flight_plan_nav.c, orbitPeriodAtRadiusDs
const FP_MIN_CRUISE_MPS = 1;
const FP_PATTERN_MAX_RATE_RADS = 0.25;

const WITHOUT_SPEED = new Set(["alt_change", "delay", "rtl"]);

/** The firmware's orbit period in deciseconds, which converts a hold's duration to turns and back. */
export function orbitPeriodDs(speedCmS: number, settings: OrbitSettings): number {
    const radiusM = settings.holdRadiusCm / 100;
    // A waypoint's speed is capped at the maximum velocity (flight_plan_nav.c, cruiseMpsForSpeed).
    const cappedCmS = speedCmS > 0 ? Math.min(speedCmS, settings.maxVelocityCmS) : settings.maxVelocityCmS;
    const cruiseMps = Math.max(cappedCmS / 100, FP_MIN_CRUISE_MPS);
    const rateRads = Math.min(cruiseMps, radiusM * FP_PATTERN_MAX_RATE_RADS) / radiusM;
    return Math.min(Math.round((10 * 2 * Math.PI) / rateRads), 0xffff);
}

/** A NAV_WAYPOINT with a pass radius is a fly-by; the firmware reads any radius but 0 as one. */
export function isFlyBy(item: Pick<MissionItem, "param3">): boolean {
    return item.param3 !== 0 && !Number.isNaN(item.param3);
}

/** Commands whose item has no position and no altitude, so no coordinate frame: MAV_FRAME_MISSION. */
const WITHOUT_FRAME = new Set<number>([MAV_CMD.DO_CHANGE_SPEED, MAV_CMD.NAV_DELAY, MAV_CMD.NAV_RETURN_TO_LAUNCH]);

function item(command: number, fields: Partial<MissionItem> = {}): MissionItem {
    return {
        command,
        // AMSL. MAV_FRAME_GLOBAL supersedes MAV_FRAME_GLOBAL_INT; the firmware sends the same frames.
        frame: WITHOUT_FRAME.has(command) ? MAV_FRAME.MISSION : MAV_FRAME.GLOBAL,
        param1: 0,
        param2: 0,
        param3: 0,
        // A positional item's param4 is its yaw (or loiter exit track): NaN keeps the vehicle's own, 0 would be north.
        param4: isPositionalItem(command) ? Number.NaN : 0,
        x: 0,
        y: 0,
        z: 0,
        ...fields,
    };
}

/**
 * Converts the Flight Plan tab's waypoints to mission items as the firmware's mission protocol reads
 * them (telemetry/mavlink_mission.c). Altitudes stay AMSL. A positional waypoint whose speed differs
 * from the one before it is preceded by a DO_CHANGE_SPEED item, which the firmware stores since
 * betaflight/betaflight#16142. `losses` lists what the items do not carry, known before anything is sent.
 * `waypoints` gives the plan position of each item that is not a speed item.
 */
export function planToMissionItems(
    plan: readonly PlanWaypoint[],
    options: MissionConversionOptions = {},
): { items: MissionItem[]; losses: MissionLoss[]; waypoints: number[] } {
    const orbit = options.orbit ?? DEFAULT_ORBIT_SETTINGS;
    const items: MissionItem[] = [];
    const losses: MissionLoss[] = [];
    const waypoints: number[] = [];
    let speedInEffect = 0;

    plan.forEach((wp, index) => {
        if (wp.type === "yaw_rate") {
            // MAVLink has no yaw rate limit: NAV_SET_YAW_SPEED's param2 is a vehicle speed.
            losses.push({ waypoint: index, kind: "yaw_rate" });
            return;
        }
        waypoints.push(index);
        // The mission protocol has no field for either: the firmware stores its defaults (mavlink_mission.c).
        // Both belong to the leg to a waypoint: a modifier (a delay, say) flies none, and may still carry
        // the values of the type it was changed from.
        const fliesLeg = !MODIFIER_TYPES.has(wp.type);
        if (fliesLeg && Number.isFinite(wp.vertRate) && Math.round(wp.vertRate!) > 0) {
            losses.push({ waypoint: index, kind: "vertRate" });
        }
        if (fliesLeg && wp.yawBehaviour !== undefined && wp.yawBehaviour.toUpperCase() !== "DEFAULT") {
            losses.push({ waypoint: index, kind: "yawBehaviour" });
        }
        const durationDs = Math.round(wp.duration * MINUTES_TO_DECISECONDS);
        const speedCmS = Math.round(wp.speed * KNOTS_TO_CMS);
        const position = {
            x: Math.round(wp.latitude * 1e7),
            y: Math.round(wp.longitude * 1e7),
            z: Math.round(wp.altitude * FEET_TO_CM) / 100,
        };

        if (!WITHOUT_SPEED.has(wp.type) && speedCmS !== speedInEffect) {
            items.push(
                // -2 returns to the default speed; Betaflight refuses a speed of 0.
                item(MAV_CMD.DO_CHANGE_SPEED, {
                    param1: SPEED_TYPE.GROUNDSPEED,
                    param2: speedCmS === 0 ? -2 : speedCmS / 100,
                    param3: -1,
                }),
            );
            speedInEffect = speedCmS;
        }

        switch (wp.type) {
            case "hold":
                if (wp.pattern === "figure8") {
                    // No MAVLink command flies a figure 8; it becomes a timed hold.
                    losses.push({ waypoint: index, kind: "figure8" });
                }
                // A fixed wing circles at its loiter radius and cruise speed (flight_plan_nav_wing.c), which
                // are not known here, so the turns of its orbit cannot be given: it becomes a timed hold.
                const wingOrbit = options.fixedWing === true && wp.pattern !== "none" && wp.pattern !== "figure8";
                if (wingOrbit) {
                    losses.push({ waypoint: index, kind: "wingOrbit" });
                }
                // The turns are worked out with the vehicle's hold radius and maximum velocity.
                if (!wingOrbit && wp.pattern !== "none" && wp.pattern !== "figure8" && options.orbitKnown === false) {
                    losses.push({ waypoint: index, kind: "orbitSettings" });
                }
                if (wp.pattern === "none" || wp.pattern === "figure8" || wingOrbit) {
                    // The firmware reads LOITER_TIME as a hold with no pattern, LOITER_TURNS as an orbit.
                    items.push(item(MAV_CMD.NAV_LOITER_TIME, { ...position, param1: durationDs / 10 }));
                } else {
                    items.push(
                        item(MAV_CMD.NAV_LOITER_TURNS, {
                            ...position,
                            // The vehicle converts turns back at the speed it will fly.
                            param1: durationDs / orbitPeriodDs(speedCmS, orbit),
                            param3: orbit.holdRadiusCm / 100,
                        }),
                    );
                }
                break;
            case "land":
            case "takeoff":
                // The firmware flies a land's duration as a loiter before the descent and a takeoff's as
                // one after the climb; the mission protocol stores neither (mavlink_mission.c).
                if (durationDs > 0) {
                    losses.push({ waypoint: index, kind: "stationDuration" });
                }
                items.push(item(wp.type === "land" ? MAV_CMD.NAV_LAND : MAV_CMD.NAV_TAKEOFF, position));
                break;
            case "alt_change":
                items.push(item(MAV_CMD.NAV_CONTINUE_AND_CHANGE_ALT, { z: position.z }));
                break;
            case "rtl":
                items.push(item(MAV_CMD.NAV_RETURN_TO_LAUNCH));
                break;
            case "delay":
                // Hour, minute and second at -1: a delay in seconds, not a time of day.
                items.push(item(MAV_CMD.NAV_DELAY, { param1: durationDs / 10, param2: -1, param3: -1, param4: -1 }));
                break;
            default:
                // NAV_WAYPOINT param3 is the pass radius: 0 passes through (flyover), more passes by.
                items.push(
                    item(MAV_CMD.NAV_WAYPOINT, {
                        ...position,
                        param1: durationDs / 10,
                        param3: wp.type === "flyby" ? 1 : 0,
                    }),
                );
        }
    });
    return { items, losses, waypoints };
}

/** Mission items that have a position on the map. */
export function isPositionalItem(command: number): boolean {
    return (
        command === MAV_CMD.NAV_WAYPOINT ||
        command === MAV_CMD.NAV_LOITER_TIME ||
        command === MAV_CMD.NAV_LOITER_TURNS ||
        command === MAV_CMD.NAV_LOITER_UNLIM ||
        command === MAV_CMD.NAV_LAND ||
        command === MAV_CMD.NAV_TAKEOFF
    );
}

/** Why a mission item could not be read into the Flight Plan tab's editor. */
export interface MissionUnreadable {
    /** The item's position in the mission (0-based). */
    item: number;
    command: number;
    /** The item's MAV_FRAME, for `frame`. */
    frame: number;
    kind: "command" | "frame" | "position" | "altitude" | "value" | "wingOrbit" | "orbitSettings";
}

/** The firmware's limit on an altitude (telemetry/mavlink_frame.c, MAVLINK_FRAME_ALT_LIMIT_M). */
const ALTITUDE_LIMIT_M = 1_000_000;
/** The editor's lowest altitude: a waypoint below it could not be edited or moved. */
const ALTITUDE_MIN_M = (MIN_ALTITUDE_FT * FEET_TO_CM) / 100;
/** The firmware stores speeds in cm/s and durations in deciseconds, both as uint16_t. */
const UINT16_MAX = 0xffff;

const AMSL_FRAMES = new Set<number>([MAV_FRAME.GLOBAL, MAV_FRAME.GLOBAL_INT]);

/** The altitude reference of a MAV_FRAME, for a label. */
export function frameAltitudeReference(frame: number): "amsl" | "home" | "other" {
    if (AMSL_FRAMES.has(frame)) {
        return "amsl";
    }
    return frame === MAV_FRAME.GLOBAL_RELATIVE_ALT || frame === MAV_FRAME.GLOBAL_RELATIVE_ALT_INT ? "home" : "other";
}

/** A duration in seconds as deciseconds the firmware can store, or null. */
function secondsToDs(seconds: number): number | null {
    const ds = Math.round(seconds * 10);
    return Number.isFinite(seconds) && seconds >= 0 && ds <= UINT16_MAX ? ds : null;
}

/**
 * Converts mission items read from a vehicle to Flight Plan tab waypoints: the inverse of planToMissionItems,
 * for the commands that function sends. A speed item sets the speed of the waypoints after it. Values keep
 * the firmware's resolution (cm, cm/s, deciseconds) and are not rounded to the editor's display steps, so
 * that a plan read and sent back is the same mission. An orbit's turns convert at the radius the item gives.
 *
 * Nothing is guessed: an item with another command, an altitude that is not AMSL, or a value out of range is
 * listed in `unreadable` and left out. The mission protocol does not report a waypoint's climb rate or yaw
 * behaviour, or how long a land or takeoff waypoint stays, reads a figure 8 as a plain hold, and leaves yaw
 * rate waypoints out; none of that can be known from the items.
 */
export function missionItemsToPlan(
    items: readonly MissionItem[],
    options: MissionConversionOptions = {},
): { waypoints: PlanWaypoint[]; unreadable: MissionUnreadable[] } {
    const orbit = options.orbit ?? DEFAULT_ORBIT_SETTINGS;
    const waypoints: PlanWaypoint[] = [];
    const unreadable: MissionUnreadable[] = [];
    let speedCmS = 0;

    items.forEach((it, index) => {
        const reject = (kind: MissionUnreadable["kind"]) =>
            unreadable.push({ item: index, command: it.command, frame: it.frame, kind });
        const add = (type: string, fields: Partial<PlanWaypoint> = {}) =>
            waypoints.push({
                latitude: 0,
                longitude: 0,
                altitude: 0,
                speed: 0,
                type,
                duration: 0,
                pattern: "none",
                ...fields,
            });

        if (it.command === MAV_CMD.DO_CHANGE_SPEED) {
            // Ground speed or air speed, as the firmware takes both; -1 keeps the speed, -2 is the default.
            const typed = it.param1 === SPEED_TYPE.GROUNDSPEED || it.param1 === SPEED_TYPE.AIRSPEED;
            const next = Math.round(it.param2 * 100);
            if (!typed || !Number.isFinite(it.param2)) {
                reject("value");
            } else if (it.param2 === -2) {
                speedCmS = 0;
            } else if (it.param2 === -1) {
                // No change.
            } else if (it.param2 <= 0 || next > UINT16_MAX) {
                reject("value");
            } else {
                speedCmS = next;
            }
            return;
        }

        // An unlimited loiter has no waypoint in the editor.
        const positional = isPositionalItem(it.command) && it.command !== MAV_CMD.NAV_LOITER_UNLIM;
        const hasAltitude = positional || it.command === MAV_CMD.NAV_CONTINUE_AND_CHANGE_ALT;
        if (!hasAltitude && it.command !== MAV_CMD.NAV_DELAY && it.command !== MAV_CMD.NAV_RETURN_TO_LAUNCH) {
            return reject("command");
        }
        if (hasAltitude && !AMSL_FRAMES.has(it.frame)) {
            return reject("frame");
        }
        if (hasAltitude && !(Number.isFinite(it.z) && it.z >= ALTITUDE_MIN_M && it.z <= ALTITUDE_LIMIT_M)) {
            return reject("altitude");
        }
        if (positional && !(Math.abs(it.x) <= 90e7 && Math.abs(it.y) <= 180e7)) {
            return reject("position");
        }
        const place = {
            latitude: it.x / 1e7,
            longitude: it.y / 1e7,
            altitude: Math.round(it.z * 100) / FEET_TO_CM,
            speed: speedCmS / KNOTS_TO_CMS,
        };

        switch (it.command) {
            case MAV_CMD.NAV_WAYPOINT:
            case MAV_CMD.NAV_LOITER_TIME: {
                const ds = secondsToDs(it.param1);
                if (ds === null) {
                    return reject("value");
                }
                const type = it.command === MAV_CMD.NAV_LOITER_TIME ? "hold" : isFlyBy(it) ? "flyby" : "flyover";
                return add(type, { ...place, duration: ds / MINUTES_TO_DECISECONDS });
            }
            case MAV_CMD.NAV_LOITER_TURNS: {
                // A fixed wing circles at its loiter radius and cruise speed (flight_plan_nav_wing.c), which
                // are not known here: its turns are no duration that can be given.
                if (options.fixedWing) {
                    return reject("wingOrbit");
                }
                if (options.orbitKnown === false) {
                    return reject("orbitSettings");
                }
                // The period depends on the radius flown: the item's own when it gives one.
                const radiusCm = it.param3 > 0 ? it.param3 * 100 : orbit.holdRadiusCm;
                const ds = Math.round(it.param1 * orbitPeriodDs(speedCmS, { ...orbit, holdRadiusCm: radiusCm }));
                if (!(it.param1 >= 0) || !(ds <= UINT16_MAX)) {
                    return reject("value");
                }
                return add("hold", { ...place, duration: ds / MINUTES_TO_DECISECONDS, pattern: "orbit" });
            }
            case MAV_CMD.NAV_LAND:
                return add("land", place);
            case MAV_CMD.NAV_TAKEOFF:
                return add("takeoff", place);
            case MAV_CMD.NAV_CONTINUE_AND_CHANGE_ALT:
                return add("alt_change", { altitude: place.altitude });
            case MAV_CMD.NAV_DELAY: {
                // A negative param1 is a time of day, which the firmware refuses.
                const ds = secondsToDs(it.param1);
                return ds === null ? reject("value") : add("delay", { duration: ds / MINUTES_TO_DECISECONDS });
            }
            default:
                // NAV_RETURN_TO_LAUNCH keeps the speed in effect, as the firmware stores it.
                return add("rtl", { speed: place.speed });
        }
    });
    return { waypoints, unreadable };
}

/** What changed between the items sent and the items the vehicle kept, by the plan's waypoint position. */
export interface MissionDifference {
    waypoint: number;
    kind: "speed" | "flyover" | "duration" | "position" | "altitude" | "missing" | "extra";
}

/** Metres: altitudes cross the wire as float32. */
const ALTITUDE_TOLERANCE_M = 0.01;
/** Deciseconds: the firmware stores durations in whole deciseconds. */
const DURATION_TOLERANCE_DS = 1.5;

/**
 * Compares a sent mission with the one read back after the upload, waypoint by waypoint, ignoring the
 * rounding the wire and the firmware's units allow. Speed items the vehicle dropped show as a speed
 * difference on the waypoints they applied to. `waypoints` numbers the differences
 * as in the plan (from planToMissionItems), since waypoints MAVLink can't carry are not sent.
 */
export function compareMissions(
    sent: readonly MissionItem[],
    kept: readonly MissionItem[],
    options: { orbit?: OrbitSettings; waypoints?: readonly number[] } = {},
): MissionDifference[] {
    const orbit = options.orbit ?? DEFAULT_ORBIT_SETTINGS;
    const differences: MissionDifference[] = [];
    const sentWaypoints = withSpeeds(sent);
    const keptWaypoints = withSpeeds(kept);
    sentWaypoints.forEach((wanted, index) => {
        const got = keptWaypoints[index];
        const waypoint = options.waypoints?.[index] ?? index;
        if (got?.item.command !== wanted.item.command) {
            differences.push({ waypoint, kind: "missing" });
            return;
        }
        const positional = isPositionalItem(wanted.item.command);
        if (positional && (got.item.x !== wanted.item.x || got.item.y !== wanted.item.y)) {
            differences.push({ waypoint, kind: "position" });
        }
        const hasAltitude = positional || wanted.item.command === MAV_CMD.NAV_CONTINUE_AND_CHANGE_ALT;
        if (hasAltitude && Math.abs(got.item.z - wanted.item.z) > ALTITUDE_TOLERANCE_M) {
            differences.push({ waypoint, kind: "altitude" });
        }
        if (positional && Math.abs(got.speed - wanted.speed) > 0.01) {
            differences.push({ waypoint, kind: "speed" });
        }
        if (wanted.item.command === MAV_CMD.NAV_WAYPOINT && isFlyBy(wanted.item) !== isFlyBy(got.item)) {
            differences.push({ waypoint, kind: "flyover" });
        }
        // Each side converts at the radius its item gives: the vehicle reports the one it flies.
        const wantedDuration = durationDs(wanted, orbit);
        const keptDuration = durationDs(got, orbit);
        if (
            wantedDuration !== null &&
            keptDuration !== null &&
            Math.abs(keptDuration - wantedDuration) > DURATION_TOLERANCE_DS
        ) {
            differences.push({ waypoint, kind: "duration" });
        }
    });
    // An item that was not sent has no waypoint in the plan: it is numbered as the mission list numbers it.
    for (let index = sentWaypoints.length; index < keptWaypoints.length; index++) {
        differences.push({ waypoint: keptWaypoints[index].seq, kind: "extra" });
    }
    return differences;
}

/**
 * How long an item holds, in deciseconds, or null for an item without a duration. An orbit's turns
 * convert at the speed in effect for it, as the firmware converts them.
 */
function durationDs(entry: { item: MissionItem; speed: number }, orbit: OrbitSettings): number | null {
    switch (entry.item.command) {
        case MAV_CMD.NAV_LOITER_TURNS: {
            const holdRadiusCm = entry.item.param3 > 0 ? entry.item.param3 * 100 : orbit.holdRadiusCm;
            return entry.item.param1 * orbitPeriodDs(Math.round(entry.speed * 100), { ...orbit, holdRadiusCm });
        }
        case MAV_CMD.NAV_WAYPOINT:
        case MAV_CMD.NAV_LOITER_TIME:
        case MAV_CMD.NAV_DELAY:
            return entry.item.param1 * 10;
        default:
            return null;
    }
}

/** The speed in effect after a DO_CHANGE_SPEED: -2 returns to the default (0), -1 and other negatives keep it. */
function speedAfterChange(param2: number, speed: number): number {
    if (param2 === -2) {
        return 0;
    }
    return param2 >= 0 ? param2 : speed;
}

/** The waypoint items of a mission, each with the ground speed in effect for it (0 for the default). */
function withSpeeds(items: readonly MissionItem[]): { item: MissionItem; speed: number; seq: number }[] {
    let speed = 0;
    const result: { item: MissionItem; speed: number; seq: number }[] = [];
    items.forEach((it, seq) => {
        if (it.command === MAV_CMD.DO_CHANGE_SPEED) {
            speed = speedAfterChange(it.param2, speed);
            return;
        }
        result.push({ item: it, speed, seq });
    });
    return result;
}
