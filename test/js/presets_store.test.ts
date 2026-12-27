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
import { useFlightControllerStore } from "../../src/stores/fc";
import { favoritePresets } from "../../src/components/tabs/presets/FavoritePresets";
import { usePresetsStore } from "../../src/stores/presets";
import PresetsWebsiteRepo from "../../src/components/tabs/presets/PresetsRepoIndexed/PresetsWebsiteRepo";
import type { PresetsIndex } from "../../src/components/tabs/presets/PresetsRepoIndexed/PresetsRepoIndexed";
import { presetsIndexSettings } from "./presetsIndexSettings";

function mockFetchImplementation() {
    return vi.fn((url: string) => {
        if (url.endsWith("index.json")) {
            return Promise.resolve({
                json: (): Promise<PresetsIndex> =>
                    Promise.resolve({
                        majorVersion: 1,
                        minorVersion: 0,
                        settings: presetsIndexSettings,
                        uniqueValues: {
                            category: ["Frames"],
                            keywords: ["freestyle"],
                            author: ["Eric"],
                            firmware_version: ["4.5"],
                        },
                        presets: [
                            {
                                hash: "preset-a",
                                fullPath: "preset-a.txt",
                                title: "Preset A",
                                priority: 3,
                                status: "OFFICIAL",
                                category: "Frames",
                                keywords: ["freestyle"],
                                author: "Eric",
                                firmware_version: ["4.5"],
                            },
                        ],
                    }),
            });
        }

        if (url.endsWith("preset-a.txt")) {
            return Promise.resolve({
                text: () =>
                    Promise.resolve(`#$ description: Demo preset
#$ parser: MARKED
#$ option begin (checked): Option A
set foo = on
#$ option end
#$ option begin (unchecked): Option B
set bar = on
#$ option end`),
            });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
    });
}

describe("usePresetsStore", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        const fcStore = useFlightControllerStore();
        localStorage.clear();
        favoritePresets.loadFromStorage();
        fcStore.config.flightControllerVersion = "4.5.1";
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubGlobal("fetch", mockFetchImplementation());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("loads repositories, preselects firmware filters, and opens preset details", async () => {
        const store = usePresetsStore();

        store.initialize();
        await store.reloadRepositories();

        expect(store.repositories).toHaveLength(1);
        expect(store.filterOptions.categories).toEqual(["Frames"]);
        expect(store.filters.firmwareVersions).toEqual(["4.5"]);
        expect(store.visiblePresetEntries).toHaveLength(1);

        const { preset, repository } = store.visiblePresetEntries[0];
        await store.openPresetDetails(preset, repository);

        expect(store.detailsState.loading).toBe(false);
        expect(store.selectedPreset?.title).toBe("Preset A");
        expect(store.detailsState.selectedOptionIds).toEqual(["0"]);
        expect(store.selectedPresetOptionLabels).toEqual(["Option A"]);
        expect(store.selectedPresetCliStrings).toEqual(["set foo = on"]);

        store.selectOption("1");
        expect(store.selectedPresetCliStrings).toEqual(["set foo = on", "set bar = on"]);
    });

    it("falls back to the primary source if all active indexes become invalid", () => {
        localStorage.setItem(
            "PresetSources",
            JSON.stringify({
                PresetSources: [{ name: "Only custom", url: "https://example.com", gitHubBranch: "" }],
            }),
        );
        localStorage.setItem(
            "PresetSourcesActiveIndexes",
            JSON.stringify({
                PresetSourcesActiveIndexes: [99],
            }),
        );

        const store = usePresetsStore();
        store.initialize();

        expect(store.sources[0].official).toBe(true);
        expect(store.activeSourceIndexes).toEqual([0]);
    });

    it("closes the sources dialog when transient state is reset", () => {
        const store = usePresetsStore();

        store.initialize();
        store.openSourcesManager();
        store.resetTransientState();

        expect(store.showSourcesDialog).toBe(false);
    });

    it("gracefully marks a blank-branch GitHub source as failed instead of crashing reload", async () => {
        const store = usePresetsStore();

        store.initialize();
        store.sources = [
            {
                id: "github-source",
                name: "GitHub Source",
                url: "https://github.com/betaflight/firmware-presets",
                gitHubBranch: "",
                official: false,
            },
        ];
        store.activeSourceIds = ["github-source"];

        vi.stubGlobal(
            "fetch",
            vi.fn().mockRejectedValue(new Error("Missing branch index fetch should fail gracefully.")),
        );

        await store.reloadRepositories();

        expect(store.isLoading).toBe(false);
        expect(store.failedRepositoryNames).toEqual(["GitHub Source"]);
    });

    it("ends an unclosed SKIP_IF_MISSING block with its preset and drops empty lines", () => {
        const store = usePresetsStore();
        store.appendPickedPreset({ title: "a" }, ["#$ SKIP_IF_MISSING BEGIN", "set x = 1", ""], undefined);
        store.appendPickedPreset({ title: "b" }, ["set y = 1"], undefined);

        expect(store.getPickedPresetsCli()).toEqual([
            { command: "#$ SKIP_IF_MISSING BEGIN" },
            { command: "set x = 1", skipIfMissing: true },
            { command: "set y = 1" },
        ]);
    });

    it("ignores stale preset-details responses when a newer preset is opened", async () => {
        const store = usePresetsStore();
        const finishLoad: (() => void)[] = [];
        const repository = new PresetsWebsiteRepo("https://example.com/", false, "Test");
        await repository.loadIndex();
        vi.spyOn(repository, "loadPreset").mockImplementation(
            (preset) =>
                new Promise<void>((resolve) => {
                    finishLoad.push(() => {
                        preset.originalPresetCliStrings = [`set ${preset.hash} = on`];
                        preset.options = [{ name: `Option ${preset.hash?.toUpperCase()}`, checked: true }];
                        resolve();
                    });
                }),
        );
        const presetA = { hash: "a", fullPath: "preset-a.txt", title: "Preset A" };
        const presetB = { hash: "b", fullPath: "preset-b.txt", title: "Preset B" };

        const openPresetA = store.openPresetDetails(presetA, repository);
        const openPresetB = store.openPresetDetails(presetB, repository);

        finishLoad[1]();
        await openPresetB;
        finishLoad[0]();
        await openPresetA;

        expect(store.selectedPreset?.title).toBe("Preset B");
        expect(store.selectedPresetCliStrings).toEqual(["set b = on"]);
        expect(store.detailsState.selectedOptionIds).toEqual(["0"]);
        expect(store.selectedPresetOptionLabels).toEqual(["Option B"]);
    });
});
