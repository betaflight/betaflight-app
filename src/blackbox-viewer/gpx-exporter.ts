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

import { type ExportableFlightLog, logFrames, runExportWorker } from "./export_worker";
import type { LogFrame } from "./flightlog";

/**
 * The frame time when the firmware wrote "Log start datetime". Frame times count from power-up.
 * loopIteration counts from the header: the first frame has 0, unless logging was paused at that time.
 */
function logStartTime(flightLog: ExportableFlightLog, frames: LogFrame[][]): number {
    const { looptime, pid_process_denom } = flightLog.getSysConfig();
    const [loopIteration] = frames[0][0];
    const sinceHeader = loopIteration * (looptime ?? 0) * (pid_process_denom ?? 1);
    // The parser stores NaN or Infinity for a header it cannot read
    return flightLog.getMinTime() - (Number.isFinite(sinceHeader) ? sinceHeader : 0);
}

/**
 * @param flightLog the log whose GPS track to export
 */
export function GpxExporter(flightLog: ExportableFlightLog) {
    /**
     * @param success is a callback triggered when export is done
     * @param failure is a callback triggered when the worker fails
     */
    function dump(success: (gpx: string) => void, failure: (event: Event) => void = () => {}): void {
        const frames = logFrames(flightLog);
        const request = {
            sysConfig: flightLog.getSysConfig(),
            startTime: logStartTime(flightLog, frames),
            fieldNames: flightLog.getMainFieldNames(),
            frames,
        };
        const worker = new Worker(new URL("../js/webworkers/gpx-export-worker.ts", import.meta.url));
        runExportWorker(worker, request, success, failure);
    }

    // exposed functions
    return {
        dump: dump,
    };
}
