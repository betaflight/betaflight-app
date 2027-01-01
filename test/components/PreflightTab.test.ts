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
import { watch } from "vue";
import { flushPromises, shallowMount } from "@vue/test-utils";
import PreflightTab from "../../src/components/tabs/PreflightTab.vue";
import { usePreflight } from "../../src/composables/usePreflight";
import { preflightApi, type IpLocationReport } from "../../src/js/PreflightApi";
import * as openAip from "../../src/js/notam/openaip";
import type { NotamItem } from "../../src/js/notam/index";

const mocks = vi.hoisted(() => ({
    refreshAll: vi.fn(),
}));

vi.mock("../../src/composables/usePreflight", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/composables/usePreflight")>();
    return {
        ...actual,
        usePreflight: () => ({ ...actual.usePreflight(), ...mocks }),
    };
});
vi.mock("../../src/js/utils/map", () => ({ initMap: vi.fn() }));
vi.mock("../../src/js/localization", () => ({
    i18n: { getMessage: (key: string) => key, localizePage: vi.fn() },
}));

function mountTab() {
    return shallowMount(PreflightTab, {
        global: {
            renderStubDefaultSlot: true,
            mocks: { $t: (key: string) => key },
        },
    });
}

type LocationAction = "detectLocation" | "allowIpGeolocation";
const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>();

function deferLocation(action: LocationAction) {
    let finish: (latitude: number, longitude: number) => void = () => {};
    let fail: () => void = () => {};
    if (action === "detectLocation") {
        getCurrentPosition.mockImplementationOnce((success, error) => {
            finish = (latitude, longitude) => success({ coords: { latitude, longitude } } as GeolocationPosition);
            fail = () => error?.({ message: "Location unavailable" } as GeolocationPositionError);
        });
    } else {
        vi.mocked(preflightApi.ipLocation).mockReturnValueOnce(
            new Promise<IpLocationReport>((resolve, reject) => {
                finish = (lat, lon) => resolve({ lat, lon, attribution: "IP location credit" });
                fail = () => reject(new Error("Location unavailable"));
            }),
        );
    }
    return { finish: (lat: number, lon: number) => finish(lat, lon), fail: () => fail() };
}

describe("PreflightTab", () => {
    let wrapper: ReturnType<typeof mountTab> | undefined;
    const preflight = usePreflight();

    beforeEach(() => {
        vi.resetAllMocks();
        mocks.refreshAll.mockResolvedValue(undefined);
        preflight.setManualLocation(52, 5);
        preflight.location.elevation = 10;
        preflight.location.elevationAttribution = "Elevation credit";
        preflight.setIpGeolocationConsent(true);
        preflight.notamSettings.provider = "openaip";
        preflight.notamSettings.openAipApiKey = "key";
        preflight.notams.items = [];
        preflight.notams.lastFetched = new Date("2026-01-01T12:00:00Z");
        preflight.notams.error = null;
        preflight.notams.loading = false;
        getCurrentPosition.mockImplementation((_success, error) =>
            error?.({ message: "Location unavailable" } as GeolocationPositionError),
        );
        vi.spyOn(preflightApi, "ipLocation").mockResolvedValue({ lat: 60, lon: 10, attribution: "IP location credit" });
        vi.stubGlobal("navigator", { onLine: true, geolocation: { getCurrentPosition } });
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                disconnect() {}
            },
        );
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = undefined;
        preflight.setIpGeolocationConsent(false);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    for (const action of ["detectLocation", "allowIpGeolocation"] as const) {
        it(`does not change shared coordinates or results after disposed ${action} succeeds`, async () => {
            const lookup = deferLocation(action);
            const originalLocation = { ...preflight.location };
            const originalTimestamp = preflight.notams.lastFetched;
            wrapper = mountTab();
            await flushPromises();
            const pending = wrapper.vm[action]();
            wrapper.unmount();
            wrapper = undefined;
            lookup.finish(51.5, -0.1);
            await pending;

            expect(preflight.location).toEqual(originalLocation);
            expect(preflight.notams.lastFetched).toBe(originalTimestamp);
            expect(preflight.notams.items).toEqual([]);
            expect(mocks.refreshAll).not.toHaveBeenCalled();
        });

        it(`keeps airspace unchecked on reopening when the tab closes as ${action} updates the location`, async () => {
            const lookup = deferLocation(action);
            wrapper = mountTab();
            await flushPromises();
            const airspace = () =>
                preflight.launchStatus.value.checks.find((check) => check.nameKey === "preflightCheckAirspace");
            expect(airspace()?.label).toBe("preflightAirspaceClear");
            const stop = watch(
                () => preflight.location.latitude,
                () => {
                    wrapper?.unmount();
                    wrapper = undefined;
                },
                { once: true },
            );
            try {
                const pending = wrapper.vm[action]();
                lookup.finish(51.5, -0.1);
                await pending;
                expect(wrapper).toBeUndefined();
                expect(preflight.location.latitude).toBe(51.5);
                expect(preflight.notams.lastFetched).toBeNull();
                expect(airspace()?.level).toBe("unknown");
                expect(mocks.refreshAll).not.toHaveBeenCalled();

                wrapper = mountTab();
                await flushPromises();
                expect(wrapper.get(".notam-empty").text()).toBe("preflightNotamNotChecked");
                expect(wrapper.find(".notam-timestamp").exists()).toBe(false);
                expect(airspace()?.level).toBe("unknown");

                vi.spyOn(openAip, "fetchFromOpenAip").mockResolvedValueOnce([]);
                await preflight.fetchNotams(51.5, -0.1);
                await flushPromises();
                expect(airspace()?.label).toBe("preflightAirspaceClear");
                expect(wrapper.find(".notam-timestamp").exists()).toBe(true);
            } finally {
                stop();
            }
        });

        it(`refreshes after ${action} succeeds while the tab is mounted`, async () => {
            const lookup = deferLocation(action);
            wrapper = mountTab();
            await flushPromises();
            const pending = wrapper.vm[action]();
            lookup.finish(51.5, -0.1);
            await pending;

            expect(preflight.location.latitude).toBe(51.5);
            expect(preflight.location.longitude).toBe(-0.1);
            expect(preflight.location.elevation).toBeNull();
            expect(wrapper.vm.locationError).toBeNull();
            expect(wrapper.vm.detectingLocation).toBe(false);
            expect(mocks.refreshAll).toHaveBeenCalledOnce();
        });

        it(`ignores errors from disposed ${action} without starting another lookup`, async () => {
            const lookup = deferLocation(action);
            const originalLocation = { ...preflight.location };
            wrapper = mountTab();
            await flushPromises();
            const disposed = wrapper.vm;
            const pending = disposed[action]();
            wrapper.unmount();
            wrapper = undefined;
            lookup.fail();
            await pending;

            expect(preflight.location).toEqual(originalLocation);
            expect(disposed.locationError).toBeNull();
            expect(disposed.showIpConsent).toBe(false);
            expect(mocks.refreshAll).not.toHaveBeenCalled();
            if (action === "detectLocation") {
                expect(getCurrentPosition).toHaveBeenCalledOnce();
                expect(preflightApi.ipLocation).not.toHaveBeenCalled();
            }
        });

        it(`keeps failure handling and loading cleanup for mounted ${action}`, async () => {
            preflight.setIpGeolocationConsent(false);
            const lookup = deferLocation(action);
            const originalLocation = { ...preflight.location };
            wrapper = mountTab();
            await flushPromises();
            const pending = wrapper.vm[action]();
            lookup.fail();
            await pending;

            expect(preflight.location).toEqual(originalLocation);
            expect(wrapper.vm.detectingLocation).toBe(false);
            expect(wrapper.vm.showIpConsent).toBe(action === "detectLocation");
            expect(wrapper.vm.locationError).toBe(action === "detectLocation" ? null : "preflightGeolocationFailed");
            expect(mocks.refreshAll).not.toHaveBeenCalled();
        });

        it(`keeps a replacement tab's ${action} independent of the disposed lookup`, async () => {
            const oldLookup = deferLocation(action);
            wrapper = mountTab();
            await flushPromises();
            const oldPending = wrapper.vm[action]();
            wrapper.unmount();

            const newLookup = deferLocation(action);
            wrapper = mountTab();
            await flushPromises();
            const newPending = wrapper.vm[action]();
            oldLookup.finish(51.5, -0.1);
            await oldPending;

            expect(preflight.location.latitude).toBe(52);
            expect(preflight.location.longitude).toBe(5);
            expect(wrapper.vm.detectingLocation).toBe(true);
            expect(wrapper.vm.locationError).toBeNull();

            newLookup.finish(48.85, 2.35);
            await newPending;
            expect(preflight.location.latitude).toBe(48.85);
            expect(preflight.location.longitude).toBe(2.35);
            expect(wrapper.vm.detectingLocation).toBe(false);
            expect(mocks.refreshAll).toHaveBeenCalledOnce();
        });
    }

    it("discards an IP fallback that was already pending when GPS detection was disposed", async () => {
        const fallback = deferLocation("allowIpGeolocation");
        const originalLocation = { ...preflight.location };
        wrapper = mountTab();
        await flushPromises();
        const pending = wrapper.vm.detectLocation();
        await flushPromises();
        expect(getCurrentPosition).toHaveBeenCalledTimes(2);
        expect(preflightApi.ipLocation).toHaveBeenCalledOnce();
        wrapper.unmount();
        wrapper = undefined;
        fallback.finish(51.5, -0.1);
        await pending;

        expect(preflight.location).toEqual(originalLocation);
        expect(mocks.refreshAll).not.toHaveBeenCalled();
    });

    for (const lookup of ["useGeolocation", "useIpGeolocationFallback"] as const) {
        it(`does not start ${lookup} with an already cancelled signal`, async () => {
            const controller = new AbortController();
            controller.abort();
            await expect(preflight[lookup](controller.signal)).rejects.toMatchObject({ name: "AbortError" });
            expect(getCurrentPosition).not.toHaveBeenCalled();
            expect(preflightApi.ipLocation).not.toHaveBeenCalled();
        });
    }

    it("shows unchecked airspace before a lookup completes", async () => {
        preflight.notams.lastFetched = null;
        wrapper = mountTab();
        await flushPromises();

        expect(wrapper.get(".notam-empty").text()).toBe("preflightNotamNotChecked");
        expect(wrapper.find(".notam-timestamp").exists()).toBe(false);
    });

    it("shows unchecked after cancellation and no notices only after a successful empty lookup", async () => {
        let finish: (items: NotamItem[]) => void = () => {};
        const fetchOpenAip = vi
            .spyOn(openAip, "fetchFromOpenAip")
            .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        wrapper = mountTab();
        await flushPromises();
        const pending = preflight.fetchNotams(52, 5);
        wrapper.unmount();
        finish([]);
        await pending;
        wrapper = mountTab();
        await flushPromises();

        expect(wrapper.get(".notam-empty").text()).toBe("preflightNotamNotChecked");
        expect(preflight.notams.lastFetched).toBeNull();

        fetchOpenAip.mockResolvedValueOnce([]);
        await preflight.fetchNotams(52, 5);
        await flushPromises();
        expect(wrapper.get(".notam-empty").text()).toBe("preflightNotamEmpty");
        expect(wrapper.find(".notam-timestamp").exists()).toBe(true);
    });

    it.each(["loading", "error"] as const)("keeps the airspace %s state ahead of unchecked", async (state) => {
        preflight.notams.lastFetched = null;
        preflight.notams.loading = state === "loading";
        preflight.notams.error = state === "error" ? "Network unavailable" : null;
        wrapper = mountTab();
        await flushPromises();

        expect(wrapper.find(`.notam-${state}`).exists()).toBe(true);
        expect(wrapper.find(".notam-empty").exists()).toBe(false);
    });
});
