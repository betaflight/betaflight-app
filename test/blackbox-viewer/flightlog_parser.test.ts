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

import { describe, expect, it } from "vitest";
import { FlightLogParser, type LogEvent } from "../../src/blackbox-viewer/flightlog_parser";
import { FlightLogEvent } from "../../src/blackbox-viewer/flightlog_fielddefs";
import { headerBytes, inflightAdjustmentEvent, signedVB, START_MARKER, unsignedVB } from "./syntheticLog";

// A minimal log: two fields, an I-frame at iteration 0 and a P-frame after it. The P-frame's
// iteration is predicted from the sampling interval, which is what these tests vary.
const HEADER = [
    "H Product:Blackbox flight data recorder by Nicholas Sherlock",
    "H Data version:2",
    "H Field I name:loopIteration,time",
    "H Field I signed:0,0",
    "H Field I predictor:0,0",
    "H Field I encoding:1,1",
    "H Field P predictor:6,2",
    "H Field P encoding:9,0",
];

function logBytes(...extraHeader: string[]): Uint8Array {
    const text = `${[...HEADER, ...extraHeader].join("\n")}\n`;
    const bytes = [...text].map((c) => c.codePointAt(0)!);
    // I-frame: loopIteration 0, time 1000 (unsigned VB); P-frame: time delta 0 (signed VB).
    bytes.push(0x49, 0, 0xe8, 0x07, 0x50, 0);
    return new Uint8Array(bytes);
}

function parse(...extraHeader: string[]) {
    const bytes = logBytes(...extraHeader);
    const parser = new FlightLogParser(bytes);
    const frames: { type: string; iteration: number }[] = [];
    parser.onFrameReady = (valid, frame, frameType, _offset, _size) => {
        if (frameType !== "E" && valid) {
            frames.push({ type: frameType, iteration: frame[0] });
        }
    };
    parser.parseHeader(0, bytes.length);
    parser.parseLogData(false, undefined, bytes.length);
    return { parser, frames };
}

describe("FlightLogParser sampling interval", () => {
    it("predicts the next logged iteration from a valid P interval", () => {
        const { parser, frames } = parse("H P interval:1/2");

        expect(frames).toEqual([
            { type: "I", iteration: 0 },
            { type: "P", iteration: 2 },
        ]);
        expect(parser.stats.intentionallyAbsentIterations).toBe(1);
    });

    // Each of these used to make shouldHaveFrame() false for every iteration, so the first
    // P-frame looped forever in countIntentionallySkippedFrames() and froze the viewer.
    it.each([["H P interval:0"], ["H P interval:1/0"], ["H P interval:0/2"], ["H P interval:x"], ["H I interval:x"]])(
        "treats a garbled %s as logging every frame",
        (line) => {
            const { parser, frames } = parse(line);

            expect(frames).toEqual([
                { type: "I", iteration: 0 },
                { type: "P", iteration: 1 },
            ]);
            expect(parser.sysConfig.frameIntervalPNum).toBeGreaterThanOrEqual(1);
            expect(parser.sysConfig.frameIntervalPDenom).toBeGreaterThanOrEqual(1);
            expect(parser.sysConfig.frameIntervalI).toBeGreaterThanOrEqual(1);
        },
    );

    it("still clamps an I interval below 1", () => {
        expect(parse("H I interval:0").parser.sysConfig.frameIntervalI).toBe(1);
    });
});

/** A minimal I/P-only header with the given Firmware revision line. */
function minimalHeader(firmwareRevision: string): string[] {
    return [
        START_MARKER,
        "H Data version:2",
        `H Firmware revision:${firmwareRevision}`,
        "H Field I name:loopIteration,time",
        "H Field I signed:0,0",
        "H Field I predictor:0,0",
        "H Field I encoding:1,1",
        "H Field P predictor:6,2",
        "H Field P encoding:9,0",
    ];
}

describe("FlightLogParser INFLIGHT_ADJUSTMENT event", () => {
    /**
     * Parse a minimal log with the given firmware revision and one INFLIGHT_ADJUSTMENT
     * event, returning the parsed event. Goes through parseHeader → parseInflightAdjustment,
     * so it catches a missing or misplaced getInflightAdjustmentFunctions() call in
     * parseHeader().
     */
    function parseAdjustment(firmwareRevision: string, func: number, value: number) {
        // Log: I-frame at iteration 0, time 1000; event after it; P-frame.
        const header = headerBytes(minimalHeader(firmwareRevision));
        const iFrame = [
            "I".codePointAt(0)!,
            ...unsignedVB(0), // loopIteration
            ...unsignedVB(1000), // time
        ];
        const event = inflightAdjustmentEvent(func, value);
        const pFrame = ["P".codePointAt(0)!, ...signedVB(0)]; // time delta (straight-line, previous step 0)
        const bytes = new Uint8Array([...header, ...iFrame, ...event, ...pFrame]);

        const parser = new FlightLogParser(bytes);
        const events: LogEvent[] = [];
        parser.onFrameReady = (_valid, frame, frameType, _offset, _size) => {
            if (frameType === "E") {
                events.push(frame as LogEvent);
            }
        };
        parser.parseHeader(0, bytes.length);
        parser.parseLogData(false, undefined, bytes.length);

        const adjust = events.find((e) => e.event === FlightLogEvent.INFLIGHT_ADJUSTMENT);
        if (!adjust) {
            throw new Error("INFLIGHT_ADJUSTMENT event was not parsed");
        }
        return { parser, adjust };
    }

    it("resolves func 25 to RC Rate Roll and scales by 0.01 on Betaflight 4.5.0", () => {
        // 2025.12 and 2026.6 changes must not apply yet.
        const { parser, adjust } = parseAdjustment("Betaflight 4.5.0 (abcdef) STM32F405", 25, 100);

        expect(adjust.data.name).toBe("RC Rate Roll");
        expect(adjust.data.value).toBeCloseTo(1, 9); // 100 * 0.01
        expect(parser.sysConfig.firmwareVersion).toBe("4.5.0");
    });

    it("resolves func 25 to PID Audio on Betaflight 2026.6.0", () => {
        // 2026.6.0 removed RC Rate Roll / RC Rate Pitch / RC Expo Roll / RC Expo Pitch,
        // shifting index 25 to PID Audio (which was index 29 in 2025.12).
        const { adjust } = parseAdjustment("Betaflight 2026.6.0 (abcdef) STM32F405", 25, 100);

        expect(adjust.data.name).toBe("PID Audio");
        // PID Audio has scale 1 / scalef 1: value is not rescaled.
        expect(adjust.data.value).toBeCloseTo(100, 9);
    });

    it("leaves func 25 as Unknown on non-Betaflight firmware", () => {
        // Fallback returns only IDs 0..8; ID 25 must not resolve, so the value
        // comes through unscaled and the name stays "Unknown".
        const { adjust } = parseAdjustment("INAV 7.1.0", 25, 100);

        expect(adjust.data.name).toBe("Unknown");
        expect(adjust.data.value).toBeCloseTo(100, 9);
    });
});
