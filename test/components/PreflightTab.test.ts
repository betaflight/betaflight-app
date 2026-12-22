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
import { flushPromises, shallowMount } from "@vue/test-utils";
import PreflightTab from "../../src/components/tabs/PreflightTab.vue";
import { usePreflight } from "../../src/composables/usePreflight";

const mocks = vi.hoisted(() => ({
    useGeolocation: vi.fn(),
    useIpGeolocationFallback: vi.fn(),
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

describe("PreflightTab geolocation lifetime", () => {
    let wrapper: ReturnType<typeof mountTab> | undefined;

    beforeEach(() => {
        vi.resetAllMocks();
        mocks.refreshAll.mockResolvedValue(undefined);
        const preflight = usePreflight();
        preflight.location.latitude = null;
        preflight.location.longitude = null;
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
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    for (const [action, lookup] of [
        ["detectLocation", "useGeolocation"],
        ["allowIpGeolocation", "useIpGeolocationFallback"],
    ] as const) {
        it(`does not refresh after ${lookup} finishes on an unmounted tab`, async () => {
            let finish: () => void = () => {};
            mocks[lookup].mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
            wrapper = mountTab();
            await flushPromises();
            const pending = wrapper.vm[action]();
            expect(mocks[lookup]).toHaveBeenCalledOnce();
            wrapper.unmount();
            wrapper = undefined;
            finish();
            await pending;

            expect(mocks.refreshAll).not.toHaveBeenCalled();
        });

        it(`refreshes after ${lookup} succeeds while the tab is mounted`, async () => {
            mocks[lookup].mockResolvedValue(undefined);
            wrapper = mountTab();
            await flushPromises();
            await wrapper.vm[action]();

            expect(mocks[lookup]).toHaveBeenCalledOnce();
            expect(mocks.refreshAll).toHaveBeenCalledOnce();
        });
    }
});
