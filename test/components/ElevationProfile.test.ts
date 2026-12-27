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
/** The lookup answers with one elevation too few. */
let shortAnswer = false;

async function mountProfile(altitudes: number[], fields: Record<string, unknown>[] = []) {
    setActivePinia(createPinia());
    // The plan is shared by the whole app: start each test from an empty one.
    const plan = useFlightPlan();
    plan.clearPlan();
    altitudes.forEach((altitude, index) => {
        plan.addWaypoint({
            latitude: 31.5 + index / 100,
            longitude: 35.5,
            altitude,
            speed: 10,
            type: "flyover",
            ...fields[index],
        });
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
        shortAnswer = false;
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
                        results: locations
                            .slice(shortAnswer ? 1 : 0)
                            .map((location: object) => ({ ...location, elevation: groundMeters })),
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
        expect(stats).toMatch(/flightPlanGroundElev:\s*mavlinkNoData/);
        expect(stats).toMatch(/flightPlanMaxGroundElev:\s*mavlinkNoData/);
        wrapper.unmount();
    });

    it("says that the ground could not be looked up, and shows none", async () => {
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.find('[data-testid="elevation-ground-unavailable"]').exists()).toBe(true);
        expect(wrapper.find(".terrain-line").exists()).toBe(false);
        wrapper.unmount();
    });

    it("takes an answer without an elevation for every point as a failed lookup, not as sea level", async () => {
        groundMeters = 0;
        shortAnswer = true;
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.text()).toMatch(/flightPlanGroundElev:\s*mavlinkNoData/);
        expect(wrapper.find('[data-testid="elevation-ground-unavailable"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("shows ground at sea level as ground", async () => {
        groundMeters = 0;
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.text()).toMatch(/flightPlanGroundElev:\s*0 ft/);
        expect(wrapper.find('[data-testid="elevation-ground-unavailable"]').exists()).toBe(false);
        wrapper.unmount();
    });

    it("keeps every tick inside the chart, also for a plan at one altitude", async () => {
        for (const altitudes of [
            [0, 0],
            [90, 90],
            [-95, 300],
        ]) {
            const wrapper = await mountProfile(altitudes);
            const height = Number(wrapper.find("svg").attributes("viewBox")!.split(" ")[3]);
            const ys = wrapper.findAll(".y-axis text").map((label) => Number(label.attributes("y")));
            expect(ys.length).toBeGreaterThan(1);
            expect(ys.every((y) => y >= 0 && y <= height)).toBe(true);
            wrapper.unmount();
        }
    });

    const flightTime = (wrapper: Awaited<ReturnType<typeof mountProfile>>) =>
        wrapper
            .findAll(".stat")[1]!
            .text()
            .replace(/^flightPlanFlightTime:\s*/, "");

    it("counts a leg at the speed of the waypoint it flies to, and the time the plan holds", async () => {
        // 0.01° of latitude is 0.6 nautical miles: 3.6 min at 10 kn.
        const wrapper = await mountProfile([100, 100], [{ speed: 40 }, { speed: 10, type: "hold", duration: 30 }]);
        expect(flightTime(wrapper)).toBe("34 min");
        wrapper.unmount();
    });

    it("gives no flight time when a leg is flown at the vehicle's default speed", async () => {
        const wrapper = await mountProfile([100, 100], [{ speed: 10 }, { speed: 0 }]);
        expect(flightTime(wrapper)).toBe("flightPlanFlightTimeDefaultSpeed");
        wrapper.unmount();
    });

    it("names the chart for assistive technology", async () => {
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.find("svg").attributes("role")).toBe("img");
        expect(wrapper.find("svg").attributes("aria-label")).toBe("flightPlanElevationChartLabel");
        wrapper.unmount();
    });

    it("shows ground below sea level as ground, and the chart reaches down to it", async () => {
        groundMeters = -400;
        const wrapper = await mountProfile([100, 200]);
        expect(wrapper.text()).not.toMatch(/flightPlanMaxGroundElev:\s*mavlinkNoData/);
        expect(wrapper.text()).toMatch(/flightPlanMaxGroundElev:\s*-1312 ft/);
        expect(tickValues(wrapper)[0]).toBeLessThan(0);
        wrapper.unmount();
    });

    it("shows the figures of the selected waypoint, which a pointer is not needed for", async () => {
        const wrapper = await mountProfile([100, 250]);
        expect(wrapper.find('[data-testid="elevation-detail"]').exists()).toBe(false);

        const plan = useFlightPlan();
        plan.selectWaypoint(plan.sortedWaypoints.value[1]!.uid);
        await flushPromises();
        const detail = wrapper.find('[data-testid="elevation-detail"]');
        expect(detail.text()).toContain("WP2");
        expect(detail.text()).toContain("250");

        // Clear of its marker and inside the chart, with every line of text inside the box.
        const marker = wrapper.find(".waypoint-marker.selected");
        const box = detail.find("rect");
        const [top, height] = [Number(box.attributes("y")), Number(box.attributes("height"))];
        const markerY = Number(marker.attributes("cy"));
        expect(top >= 0 && (top + height < markerY || top > markerY)).toBe(true);
        expect(Number(box.attributes("x")) + Number(box.attributes("width"))).toBeLessThanOrEqual(800);
        for (const line of detail.findAll("text")) {
            const y = Number(line.attributes("y"));
            expect(y > top && y < top + height).toBe(true);
        }

        // The waypoint under the pointer comes first.
        await wrapper.findAll(".waypoint-marker")[0]!.trigger("mouseenter");
        expect(wrapper.find('[data-testid="elevation-detail"]').text()).toContain("WP1");
        wrapper.unmount();
    });
});
