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
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import { createPinia, setActivePinia } from "pinia";

import ElevationProfile from "@/components/tabs/FlightPlan/ElevationProfile.vue";
import { useFlightPlan } from "@/composables/useFlightPlan";

vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));

/** The ground at each asked point, in metres; null leaves the lookup unanswered. */
let groundMeters: number | null = null;

async function mountProfile(altitudes: number[]) {
    setActivePinia(createPinia());
    // The plan is shared by the whole app: start each test from an empty one.
    const plan = useFlightPlan();
    plan.clearPlan();
    altitudes.forEach((altitude, index) => {
        plan.addWaypoint({ latitude: 31.5 + index / 100, longitude: 35.5, altitude, speed: 10, type: "flyover" });
    });
    const wrapper = mount(ElevationProfile, {
        global: {
            mocks: { $t: (key: string) => key },
            stubs: { UiBox: defineComponent({ template: "<div><slot /></div>" }) },
        },
    });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
    return wrapper;
}

const tickValues = (wrapper: Awaited<ReturnType<typeof mountProfile>>) =>
    wrapper.findAll(".y-axis text").map((label) => Number.parseFloat(label.text()));

describe("ElevationProfile", () => {
    beforeEach(() => {
        localStorage.clear();
        // The lookup pauses between its batches.
        vi.useFakeTimers();
        groundMeters = null;
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: { body?: string }) => {
                if (groundMeters === null) {
                    throw new Error("offline");
                }
                const { locations } = JSON.parse(init?.body ?? '{"locations":[]}');
                return {
                    ok: true,
                    json: async () => ({
                        results: locations.map((location: object) => ({ ...location, elevation: groundMeters })),
                    }),
                };
            }),
        );
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("starts the chart at sea level for a plan above it", async () => {
        const wrapper = await mountProfile([100, 200]);
        expect(tickValues(wrapper)[0]).toBe(0);
        wrapper.unmount();
    });

    it("starts below sea level when a waypoint is below it, and keeps the path inside the chart", async () => {
        const wrapper = await mountProfile([-1200, -1000]);
        const ticks = tickValues(wrapper);
        expect(ticks[0]).toBeLessThan(0);
        expect(ticks[0]).toBeGreaterThanOrEqual(-1200);
        // Every point of the path lies within the drawn height.
        const height = Number(wrapper.find("svg").attributes("viewBox")!.split(" ")[3]);
        const ys = wrapper.findAll("circle").map((point) => Number(point.attributes("cy")));
        expect(ys.length).toBeGreaterThan(0);
        expect(ys.every((y) => y >= 0 && y <= height)).toBe(true);
        wrapper.unmount();
    });

    it("writes a tick's unit apart from its number", async () => {
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.find(".y-axis text").text()).toMatch(/^-?\d+ \S+$/);
        wrapper.unmount();
    });

    it("shows a dash for the ground while it is unknown, not sea level", async () => {
        const wrapper = await mountProfile([100, 200]);
        const stats = wrapper.text();
        expect(stats).toMatch(/flightPlanGroundElev:\s*–/);
        expect(stats).toMatch(/flightPlanMaxGroundElev:\s*–/);
        wrapper.unmount();
    });

    it("shows ground below sea level as ground, and the chart reaches down to it", async () => {
        groundMeters = -400;
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.text()).not.toMatch(/flightPlanMaxGroundElev:\s*–/);
        expect(wrapper.text()).toMatch(/flightPlanMaxGroundElev:\s*-1312 ft/);
        expect(tickValues(wrapper)[0]).toBeLessThan(0);
        wrapper.unmount();
    });
});
