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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mixedLog } from "./syntheticLog";
import ctzsnoozeWorkspace from "../../src/blackbox-viewer/ws_ctzsnooze.json";
import supaflyWorkspace from "../../src/blackbox-viewer/ws_supafly.json";

// The renderers need a real canvas and WebGL, and playback a running animation loop; the
// viewer's wiring is what this covers, so they are fakes that record what main.ts asks of them.
const graphs: { args: unknown[]; calls: string[] }[] = [];
vi.mock("../../src/blackbox-viewer/vendor", () => ({}));
vi.mock("../../src/blackbox-viewer/grapher", () => ({
    FlightLogGrapher: vi.fn(function (this: Record<string, unknown>, ...args: unknown[]) {
        const record = { args, calls: [] as string[] };
        graphs.push(record);
        for (const name of [
            "destroy",
            "setAnalyser",
            "refreshTheme",
            "refreshOptions",
            "refreshGraphConfig",
            "setDrawSticks",
            "refreshLogo",
            "initializeCraftModel",
        ]) {
            this[name] = () => record.calls.push(name);
        }
        this.getAnalyser = () => ({ importSpectrumFromCSV: vi.fn(), removeImportedSpectrums: vi.fn() });
    }),
}));
vi.mock("../../src/blackbox-viewer/graph_map", () => ({
    MapGrapher: vi.fn(function (this: Record<string, unknown>) {
        this.destroy = vi.fn();
    }),
}));
vi.mock("../../src/blackbox-viewer/seekbar", () => ({
    SeekBar: vi.fn(function (this: Record<string, unknown>) {
        this.destroy = vi.fn();
        this.refreshTheme = vi.fn();
    }),
}));
vi.mock("../../src/blackbox-viewer/playback_controls", () => ({
    invalidateGraph: vi.fn(),
    updateCanvasSize: vi.fn(),
    setGraphState: vi.fn(),
    setCurrentBlackboxTime: vi.fn(),
    setPlaybackRate: vi.fn(),
    setGraphZoom: vi.fn(),
    showConfigFile: vi.fn(),
    showValueTable: vi.fn(),
    logJumpBack: vi.fn(),
    logJumpForward: vi.fn(),
    logJumpStart: vi.fn(),
    logJumpEnd: vi.fn(),
    logPlayPause: vi.fn(),
    setMarker: vi.fn(),
    logSyncHere: vi.fn(),
    logSyncBack: vi.fn(),
    logSyncForward: vi.fn(),
    logSmartSync: vi.fn(),
    videoLoaded: vi.fn(),
    isExportInProgress: () => false,
}));
vi.mock("../../src/blackbox-viewer/video_handler", () => ({
    syncLogToVideo: vi.fn(),
    setVideoOffset: vi.fn(),
    setVideoTime: vi.fn(),
    setVideoInTime: vi.fn(),
    setVideoOutTime: vi.fn(),
    loadVideo: vi.fn(),
    reportVideoError: vi.fn(),
}));
vi.mock("../../src/blackbox-viewer/log_lifecycle", () => ({
    renderLogFileInfo: vi.fn(),
    renderSelectedLogInfo: vi.fn(),
    setSeekBarMode: vi.fn(),
}));
vi.mock("../../src/blackbox-viewer/export_utils", () => ({
    exportCsv: vi.fn(),
    exportGpx: vi.fn(),
    exportSpectrumToCsv: vi.fn(),
}));
vi.mock("../../src/blackbox-viewer/video_export", () => ({ cancelActiveVideoExport: vi.fn() }));

const { pinia } = await import("../../src/js/pinia_instance");
const { useLogStore } = await import("../../src/blackbox-viewer/stores/log");
const { useGraphStore } = await import("../../src/blackbox-viewer/stores/graph");
const { useWorkspaceStore } = await import("../../src/blackbox-viewer/stores/workspace");
const { useAppStore } = await import("../../src/blackbox-viewer/stores/app");
const playback = await import("../../src/blackbox-viewer/playback_controls");
const lifecycle = await import("../../src/blackbox-viewer/log_lifecycle");
const videoHandler = await import("../../src/blackbox-viewer/video_handler");
const { cancelActiveVideoExport } = await import("../../src/blackbox-viewer/video_export");
const { bootstrapViewer } = await import("../../src/blackbox-viewer/main");
const { PrefStorage } = await import("../../src/blackbox-viewer/pref_storage");
const { useSettingsStore } = await import("../../src/blackbox-viewer/stores/settings");
const { useDisplayUnits } = await import("../../src/composables/useDisplayUnits");

function mountTemplate() {
    document.body.innerHTML = `
        <div id="log-graph"></div>
        <div id="mouseNotification"></div>
        <video id="logVideo"></video>
        <canvas id="graphCanvas"></canvas>
        <canvas id="analyserCanvas"></canvas>
        <canvas id="stickCanvas"></canvas>
        <canvas id="craftCanvas"></canvas>
        <canvas id="seekbarCanvas"></canvas>`;
}

const LOG_BYTES = new Uint8Array(mixedLog(8).bytes);

describe("bootstrapViewer", () => {
    let teardown: (() => void) | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        graphs.length = 0;
        localStorage.clear();
        mountTemplate();
        vi.stubGlobal("alert", vi.fn());
        teardown = bootstrapViewer();
    });

    afterEach(() => {
        teardown?.();
        teardown = null;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("starts on the welcome page with the default workspaces", () => {
        expect(useLogStore(pinia).hasLog).toBe(false);
        expect(useGraphStore(pinia).graph).toBeNull();
        const workspaces = useWorkspaceStore(pinia).workspaceGraphConfigs;
        expect(workspaces[1]?.title).toBe(ctzsnoozeWorkspace[1].title);
        expect(useWorkspaceStore(pinia).activeWorkspace).toBe(1);
    });

    it("opens a log from a buffer and draws it with the workspace's graphs", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);

        expect(useLogStore(pinia).hasLog).toBe(true);
        expect(lifecycle.renderLogFileInfo).toHaveBeenCalledWith({ name: "BLACKBOX_LOG.BBL" });
        expect(graphs).toHaveLength(1);
        expect(useGraphStore(pinia).graph).not.toBeNull();
        expect(useGraphStore(pinia).graphConfig?.length).toBeGreaterThan(0);
        expect(useLogStore(pinia).currentBlackboxTime).toBe(useLogStore(pinia).flightLog!.getMinTime());
        expect(playback.setGraphZoom).toHaveBeenCalledWith(100);
    });

    it("reports a buffer that holds no log, and draws nothing", () => {
        useAppStore(pinia).loadLogBuffer!(new Uint8Array([1, 2, 3]), "junk.bbl");

        expect(alert).toHaveBeenCalled();
        expect(graphs).toHaveLength(0);
    });

    it("sends a video by its extension, and a big file without a known one, to the video player", () => {
        const mp4 = new File([], "flight.MP4");
        const big = { name: "capture.dat", size: 11 * 1024 * 1024 } as File;
        useAppStore(pinia).loadFiles!([mp4, big]);
        expect(vi.mocked(videoHandler.loadVideo).mock.calls).toEqual([[mp4], [big]]);
    });

    it("reports a log file too short to hold a log", async () => {
        vi.useRealTimers();
        useAppStore(pinia).loadFiles!([new File([new Uint8Array(40)], "tiny.bbl")]);

        await vi.waitFor(() => expect(alert).toHaveBeenCalled());
        expect(graphs).toHaveLength(0);
    });

    it("reads a short CLI dump as a configuration file, not a log", async () => {
        vi.useRealTimers();
        useAppStore(pinia).loadFiles!([new File(["# diff\nset a = 1\n"], "cli.txt")]);

        await vi.waitFor(() => expect(useGraphStore(pinia).hasConfig).toBe(true));
        expect(alert).not.toHaveBeenCalled();
    });

    it("splits a graph into one graph per field", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);
        const graphStore = useGraphStore(pinia);
        const before = graphStore.graphConfig!;
        const first = before[0];

        graphStore.expandGraphConfig!(0);

        expect(graphStore.graphConfig).toHaveLength(first.fields.length);
        expect(graphStore.graphConfig!.map((graph) => graph.label)).toEqual(first.fields.map((field) => field.name));
        expect(graphStore.lastGraphConfig).toBe(before);
    });

    it("zooms a pen with shift and the wheel, and redraws", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);
        const graphStore = useGraphStore(pinia);
        const field = graphStore.activeGraphConfig!.getGraphs()[0].fields[0];
        const before = { ...field.curve!.MinMax };

        // LegendPanel sends 0 or 1 for a scroll up: both zoom the pen out.
        graphStore.fieldWheel!(0, 0, 0, true, false, false);

        const after = graphStore.activeGraphConfig!.getGraphs()[0].fields[0].curve!.MinMax!;
        expect(after.max! - after.min!).toBeCloseTo((before.max! - before.min!) * 1.05);
        expect(graphs[0].calls).toContain("refreshGraphConfig");
    });

    it("plays and pauses with Space", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);
        document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }));
        expect(playback.logPlayPause).toHaveBeenCalledOnce();
    });

    it("steps through the log with the wheel over the graph", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);
        const canvas = document.getElementById("graphCanvas")!;
        canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
        expect(playback.logJumpForward).toHaveBeenCalledWith(0.1);
        canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 1, shiftKey: true, bubbles: true }));
        expect(playback.setGraphZoom).toHaveBeenLastCalledWith(90);

        vi.mocked(playback.logJumpForward).mockClear();
        document.getElementById("log-graph")!.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true }));
        expect(playback.logJumpForward).not.toHaveBeenCalled();
    });

    it("applies a built-in workspace", () => {
        useWorkspaceStore(pinia).applyDefaultWorkspace!(2);
        expect(useWorkspaceStore(pinia).workspaceGraphConfigs[1]?.title).toBe(supaflyWorkspace[1].title);
        expect(JSON.parse(localStorage.getItem("workspaceGraphConfigs")!)[1].title).toBe(supaflyWorkspace[1].title);
    });

    it("undoes everything it set up on teardown", () => {
        useAppStore(pinia).loadLogBuffer!(LOG_BYTES);
        const removed = vi.spyOn(document, "removeEventListener");
        const removedFromWindow = vi.spyOn(window, "removeEventListener");
        teardown!();
        teardown = null;

        expect(cancelActiveVideoExport).toHaveBeenCalled();
        expect(graphs[0].calls).toContain("destroy");
        expect(useGraphStore(pinia).graph).toBeNull();
        // Newest first: the capture-phase Space guard went on last.
        expect(removed.mock.calls.map(([type, , capture]) => [type, capture === true])).toEqual([
            ["keydown", true],
            ["keydown", false],
            ["wheel", false],
        ]);
        expect(removedFromWindow.mock.calls.map(([type]) => type)).toContain("resize");
    });
});

describe("graph bounds across a change of units", () => {
    let teardown: (() => void) | null = null;
    const speedGraph = (max: number) => [
        { label: "GPS", fields: [{ name: "GPS_speed", curve: { MinMax: { min: 0, max } } }] },
    ];
    const savedSpeedMax = () =>
        JSON.parse(localStorage.getItem("workspaceGraphConfigs")!)[1].graphConfig[0].fields[0].curve.MinMax.max;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        localStorage.clear();
        mountTemplate();
        // Saved by an older version, which charted speed in m/s.
        localStorage.setItem(
            "workspaceGraphConfigs",
            JSON.stringify([null, { title: "Speed", graphConfig: speedGraph(10) }]),
        );
        localStorage.setItem("graphConfig", JSON.stringify(speedGraph(20)));
        useSettingsStore(pinia).userSettings.speedInMetersPerSecond = false;
        useDisplayUnits().setUnitSystem("metric");
        teardown = bootstrapViewer();
    });

    afterEach(() => {
        teardown?.();
        teardown = null;
        vi.useRealTimers();
    });

    it("converts the saved bounds to the current units at startup, keeping their raw range", () => {
        expect(
            useWorkspaceStore(pinia).workspaceGraphConfigs[1]?.graphConfig?.[0].fields[0].curve?.MinMax?.max,
        ).toBeCloseTo(36, 9);
        expect(savedSpeedMax()).toBeCloseTo(36, 9);
        // The config last on screen is saved apart from the workspaces and loaded later at startup.
        expect(useGraphStore(pinia).graphConfig?.[0].fields[0].curve?.MinMax?.max).toBeCloseTo(72, 9);
        expect(JSON.parse(localStorage.getItem("graphConfig")!).graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(
            72,
            9,
        );
        expect(JSON.parse(localStorage.getItem("workspaceChartUnits")!)).toEqual({
            speedUnits: 2,
            altitudeUnits: 1,
            distanceUnits: 1,
        });
    });

    it("converts them again when the units change while the viewer is open", async () => {
        useDisplayUnits().setUnitSystem("imperial");
        await Promise.resolve();
        expect(savedSpeedMax()).toBeCloseTo(22.369, 9);

        useSettingsStore(pinia).userSettings.speedInMetersPerSecond = true;
        await Promise.resolve();
        expect(savedSpeedMax()).toBeCloseTo(10, 9);
        expect(JSON.parse(localStorage.getItem("workspaceChartUnits")!)).toEqual({
            speedUnits: 1,
            altitudeUnits: 2,
            distanceUnits: 2,
        });
    });
});

describe("legacy pitot bounds migration", () => {
    const KMH_M = { speedUnits: 2, altitudeUnits: 1, distanceUnits: 1 } as const;
    const MPS_M = { speedUnits: 1, altitudeUnits: 1, distanceUnits: 1 } as const;
    let teardown: (() => void) | null = null;

    const pitotGraphConfig = (max: number) => [
        { label: "Pitot", fields: [{ name: "pitot[0]", curve: { MinMax: { min: 0, max } } }] },
    ];

    const savedWorkspaces = () => JSON.parse(localStorage.getItem("workspaceGraphConfigs")!);
    const savedGraphConfig = () => JSON.parse(localStorage.getItem("graphConfig")!);

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        localStorage.clear();
        mountTemplate();
        vi.stubGlobal("alert", vi.fn());
        // Legacy preferences: pitot in m/s, chartUnits km/h.
        localStorage.setItem("workspaceChartUnits", JSON.stringify(KMH_M));
        localStorage.setItem(
            "workspaceGraphConfigs",
            JSON.stringify([null, { title: "Pitot", graphConfig: pitotGraphConfig(100) }]),
        );
        localStorage.setItem("graphConfig", JSON.stringify(pitotGraphConfig(200)));
        useSettingsStore(pinia).userSettings.speedInMetersPerSecond = true;
        useDisplayUnits().setUnitSystem("metric");
    });

    afterEach(() => {
        teardown?.();
        teardown = null;
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("migrates legacy pitot bounds once and marks every workspace", () => {
        teardown = bootstrapViewer();

        const ws = savedWorkspaces();
        expect(ws[1].pitotBoundsMigrated).toBe(true);
        expect(ws[1].graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(100, 9);
        const gc = savedGraphConfig();
        expect(gc.pitotBoundsMigrated).toBe(true);
        expect(gc.graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(200, 9);
    });

    it("does not remigrate on the next startup", () => {
        teardown = bootstrapViewer();
        teardown!();
        teardown = null;

        teardown = bootstrapViewer();
        const ws = savedWorkspaces();
        expect(ws[1].graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(100, 9);
        const gc = savedGraphConfig();
        expect(gc.graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(200, 9);
    });

    it("migrates a workspace again on the next startup when its write fails", () => {
        // Keep km/h as the current unit, so a second conversion changes the values.
        useSettingsStore(pinia).userSettings.speedInMetersPerSecond = false;

        // Simulate a quota failure: ignore each write of workspaceGraphConfigs.
        const originalSet = PrefStorage.prototype.set;
        vi.spyOn(PrefStorage.prototype, "set").mockImplementation(function (
            this: InstanceType<typeof PrefStorage>,
            key: string,
            value: unknown,
        ) {
            if (key === "workspaceGraphConfigs") {
                return;
            }
            return originalSet.call(this, key, value);
        });
        teardown = bootstrapViewer();
        teardown!();
        vi.restoreAllMocks();

        // Second startup: the write succeeds. 100 m/s is 360 km/h, and 200 m/s is 720 km/h.
        teardown = bootstrapViewer();
        teardown!();
        expect(savedWorkspaces()[1].pitotBoundsMigrated).toBe(true);
        expect(savedWorkspaces()[1].graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(360, 9);
        expect(savedGraphConfig().graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(720, 9);

        // Third startup: all records have the flag, so no value changes.
        teardown = bootstrapViewer();
        expect(savedWorkspaces()[1].graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(360, 9);
        expect(savedGraphConfig().graphConfig[0].fields[0].curve.MinMax.max).toBeCloseTo(720, 9);
    });
});
