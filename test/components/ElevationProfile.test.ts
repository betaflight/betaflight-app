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

// A text with a number in it shows the number, so that a test can tell which waypoint is named.
vi.mock("i18next-vue", () => ({
    useTranslation: () => ({
        t: (key: string, params?: { number?: number; altitude?: string }) =>
            params?.number ? [key, params.number, params.altitude].filter(Boolean).join(":") : key,
    }),
}));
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
        expect(stats).toMatch(/flightPlanGroundElev:\s*flightPlanNoValue/);
        expect(stats).toMatch(/flightPlanMaxGroundElev:\s*flightPlanNoValue/);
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
        expect(wrapper.text()).toMatch(/flightPlanGroundElev:\s*flightPlanNoValue/);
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

    it("lets a delay slow the leg after it, and does not add it to that leg's time", async () => {
        // The firmware flies the leg after a delay so that it takes at least the delay (legCruiseCapMps).
        // A 7.2 min leg after a 2 min delay still takes 7.2 min; after a 10 min delay it takes 10.
        const delay = (duration: number) => ({ type: "delay", duration, latitude: 0, longitude: 0, speed: 0 });
        const short = await mountProfile([100, 0, 100], [{ speed: 10 }, delay(2), { speed: 10 }]);
        expect(flightTime(short)).toBe("7 min");
        short.unmount();

        const long = await mountProfile([100, 0, 100], [{ speed: 10 }, delay(10), { speed: 10 }]);
        expect(flightTime(long)).toBe("10 min");
        long.unmount();
    });

    it("gives a plan that flies nowhere and waits for nothing a time of zero", async () => {
        const wrapper = await mountProfile([100]);
        expect(flightTime(wrapper)).toBe("0 min");
        wrapper.unmount();
    });

    /** Holds the next lookup back; the returned function answers it with this ground, in metres. */
    function holdNextLookup(meters: number) {
        let answer = () => {};
        vi.mocked(fetch).mockImplementationOnce((_url, init) => {
            const { locations } = JSON.parse(String(init?.body));
            const results = locations.map((location: object) => ({ ...location, elevation: meters }));
            return new Promise((resolve) => {
                answer = () => resolve({ ok: true, json: async () => ({ results }) } as Response);
            });
        });
        return () => answer();
    }
    const moveSecondWaypoint = (fields: Record<string, number>) => {
        const plan = useFlightPlan();
        const wp = plan.sortedWaypoints.value[1]!;
        plan.updateWaypoint(wp.uid, { ...wp, ...fields });
    };

    it("does not keep the ground of one place for another when a waypoint moves during the lookup", async () => {
        groundMeters = 100;
        const wrapper = await mountProfile([100, 200]);
        // The lookup for the first place is still out when the waypoint moves on; the lookup for the
        // second place fails, and then the first is answered.
        const answerFirst = holdNextLookup(100);
        moveSecondWaypoint({ latitude: 31.6 });
        await flushPromises();
        groundMeters = null;
        moveSecondWaypoint({ latitude: 31.7 });
        await flushPromises();
        answerFirst();
        await flushPromises();
        // That late answer is the ground of the first place. A change that moves nothing must not bring
        // it up as the ground under the place the waypoint is at now: that ground is looked up.
        groundMeters = 300;
        moveSecondWaypoint({ altitude: 250 });
        await vi.advanceTimersByTimeAsync(5000);
        await flushPromises();
        expect(wrapper.text()).toMatch(/flightPlanMaxGroundElev:\s*984 ft/);
        wrapper.unmount();
    });

    it("says that the ground is being looked up while it is", async () => {
        groundMeters = 100;
        const wrapper = await mountProfile([100, 200]);
        const loading = () => wrapper.find('[data-testid="elevation-ground-loading"]').exists();
        expect(loading()).toBe(false);
        const answer = holdNextLookup(100);
        moveSecondWaypoint({ latitude: 31.6 });
        await flushPromises();
        expect(loading()).toBe(true);
        answer();
        await flushPromises();
        expect(loading()).toBe(false);
        wrapper.unmount();
    });

    // Told by sight only: every edit that changes a leg starts a lookup, which would be read out each time.
    it("shows the start of a lookup outside the live region, which tells only that one failed", async () => {
        groundMeters = 100;
        const wrapper = await mountProfile([100, 200]);
        const live = () => wrapper.find('[data-testid="elevation-ground-state"]');
        expect(live().element.tagName).toBe("OUTPUT");
        const answer = holdNextLookup(100);
        moveSecondWaypoint({ latitude: 31.6 });
        await flushPromises();
        const loading = wrapper.find('[data-testid="elevation-ground-loading"]');
        expect(loading.exists()).toBe(true);
        expect(live().element.contains(loading.element)).toBe(false);
        expect(live().text()).toBe("");
        answer();
        await flushPromises();

        groundMeters = null;
        moveSecondWaypoint({ latitude: 31.7 });
        await vi.advanceTimersByTimeAsync(5000);
        await flushPromises();
        expect(live().text()).toBe("flightPlanGroundUnavailable");
        wrapper.unmount();
    });

    it("forgets the ground of a leg that is no longer in the plan", async () => {
        groundMeters = 100;
        const wrapper = await mountProfile([100, 200, 300]);
        const plan = useFlightPlan();
        const last = plan.sortedWaypoints.value[2]!;
        const lookups = () => vi.mocked(fetch).mock.calls.length;
        const settle = async () => {
            await vi.advanceTimersByTimeAsync(5000);
            await flushPromises();
        };

        // The last waypoint goes between the other two: the legs 1-2 and 2-3 are gone from the plan.
        plan.moveWaypoint(last.uid, -1);
        await settle();
        const afterMove = lookups();

        // Back again, those legs are looked up anew: a plan edited for hours keeps no leg it lost.
        plan.moveWaypoint(last.uid, 1);
        await settle();
        expect(lookups()).toBeGreaterThan(afterMove);
        wrapper.unmount();
    });

    it("gives no flight time when a leg is flown at the vehicle's default speed", async () => {
        const wrapper = await mountProfile([100, 100], [{ speed: 10 }, { speed: 0 }]);
        expect(flightTime(wrapper)).toBe("flightPlanFlightTimeDefaultSpeed");
        wrapper.unmount();
    });

    it("makes the chart's box a named keyboard stop only while it scrolls sideways", async () => {
        const observers: (() => void)[] = [];
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(callback: () => void) {
                    observers.push(callback);
                }
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        const wrapper = await mountProfile([100, 200]);
        const scroller = wrapper.find('[data-testid="elevation-chart-scroll"]');
        // The chart fits: nothing to scroll, so nothing to stop at.
        expect(scroller.attributes("tabindex")).toBeUndefined();
        expect(scroller.attributes("role")).toBeUndefined();

        Object.defineProperty(scroller.element, "scrollWidth", { value: 800, configurable: true });
        Object.defineProperty(scroller.element, "clientWidth", { value: 300, configurable: true });
        observers.forEach((notify) => notify());
        await flushPromises();
        expect(scroller.attributes()).toMatchObject({
            role: "group",
            tabindex: "0",
            "aria-label": "flightPlanElevationChartScroll",
        });
        wrapper.unmount();
        vi.unstubAllGlobals();
    });

    it("counts the last of several delays before a leg, as the firmware does", async () => {
        const delay = (duration: number) => ({ type: "delay", duration, latitude: 0, longitude: 0, speed: 0 });
        // An 11 min leg after delays of 30 and 20 min takes 20 min: the later delay replaces the earlier.
        const wrapper = await mountProfile([100, 0, 0, 100], [{ speed: 10 }, delay(30), delay(20), { speed: 10 }]);
        expect(flightTime(wrapper)).toBe("20 min");
        wrapper.unmount();
    });

    it("gives the selected waypoint's figures as text, which the chart as an image does not", async () => {
        const wrapper = await mountProfile([100, 250]);
        expect(wrapper.find('[data-testid="elevation-selected-text"]').exists()).toBe(false);
        const plan = useFlightPlan();
        plan.selectWaypoint(plan.sortedWaypoints.value[1]!.uid);
        await flushPromises();
        const text = wrapper.find('[data-testid="elevation-selected-text"]').text();
        // Whole words for a screen reader, not the chart's "WP2, Alt:".
        expect(text).toContain("flightPlanElevationSelected");
        expect(text).toContain("250 ft");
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
        expect(wrapper.text()).not.toMatch(/flightPlanMaxGroundElev:\s*flightPlanNoValue/);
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
        expect(detail.text()).toContain("flightPlanWaypointShort:2");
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
        expect(wrapper.find('[data-testid="elevation-detail"]').text()).toContain("flightPlanWaypointShort:1");
        wrapper.unmount();
    });
});
