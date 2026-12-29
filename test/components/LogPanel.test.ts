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
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import LogPanel from "../../src/components/log/LogPanel.vue";
import LogView from "../../src/components/log/LogView.vue";
import { useLogStore } from "../../src/stores/log";
import { useNavigationStore } from "../../src/stores/navigation";

vi.mock("@vueuse/core", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vueuse/core")>();
    return {
        ...actual,
        useResizeObserver: vi.fn(),
    };
});
vi.mock("../../src/js/log_window", () => ({
    openLogWindow: vi.fn(() => true),
}));
vi.mock("../../src/js/utils/checkCompatibility", () => ({
    isAndroid: vi.fn(() => false),
}));

const stubs = {
    Button: { template: "<button><slot /></button>" },
    Icon: { template: "<span />" },
    Switch: { props: ["modelValue", "size", "label"], template: "<input type='checkbox' />" },
    Tooltip: { template: "<div><slot /></div>" },
    UButton: { template: "<button><slot /></button>" },
    UIcon: { template: "<span />" },
    USwitch: { props: ["modelValue", "size", "label"], template: "<input type='checkbox' />" },
    UTooltip: { template: "<div><slot /></div>" },
    UiBox: { template: "<div><slot /></div>" },
};

describe("LogView accessibility", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it("exposes the log list as a polite role=log live region", () => {
        const wrapper = mount(LogView, {
            global: {
                stubs,
                mocks: { $t: (key: string) => key },
            },
        });

        const log = wrapper.find('[role="log"]');
        expect(log.exists()).toBe(true);
        expect(log.attributes("aria-live")).toBe("polite");
        expect(log.attributes("aria-relevant")).toBe("additions");
        expect(log.attributes("aria-atomic")).toBe("false");
        expect(log.attributes("aria-label")).toBe("tabLog");

        wrapper.unmount();
    });
});

describe("LogPanel live announcements", () => {
    let host: HTMLDivElement;

    beforeEach(() => {
        setActivePinia(createPinia());
        host = document.createElement("div");
        host.id = "main-wrapper";
        document.body.appendChild(host);
    });

    afterEach(() => {
        host.remove();
    });

    function mountPanel() {
        return mount(LogPanel, {
            global: {
                stubs,
                mocks: { $t: (key: string) => key },
            },
        });
    }

    it("announces new entries in a visually hidden live region while the panel is closed", async () => {
        const logStore = useLogStore();
        logStore.add("already logged before mount");

        const wrapper = mountPanel();
        const announcer = host.querySelector('.sr-only[aria-live="polite"]');
        expect(announcer).not.toBeNull();
        expect(announcer?.getAttribute("aria-atomic")).toBe("true");
        expect(announcer?.textContent?.trim()).toBe("");

        logStore.add("Failed to save configuration");
        await nextTick();

        expect(announcer?.textContent?.trim()).toBe("Failed to save configuration");

        wrapper.unmount();
    });

    it("re-mounts the announcement element when the same message is logged again", async () => {
        const logStore = useLogStore();
        const wrapper = mountPanel();
        const announcer = host.querySelector('.sr-only[aria-live="polite"]');

        logStore.add("Failed to save configuration");
        await nextTick();
        const firstNode = announcer?.querySelector("p");
        expect(firstNode?.textContent).toBe("Failed to save configuration");

        logStore.add("Failed to save configuration");
        await nextTick();
        const secondNode = announcer?.querySelector("p");
        expect(secondNode?.textContent).toBe("Failed to save configuration");
        expect(secondNode).not.toBe(firstNode);

        wrapper.unmount();
    });

    it("strips HTML markup so hidden announcements contain plain text with no links", async () => {
        const logStore = useLogStore();
        const wrapper = mountPanel();
        const announcer = host.querySelector('.sr-only[aria-live="polite"]');

        logStore.add('Board: <strong>SITL</strong><br><a href="https://betaflight.com">ok</a>');
        await nextTick();

        expect(announcer?.textContent?.trim()).toBe("Board: SITL ok");
        expect(announcer?.querySelector("a")).toBeNull();

        wrapper.unmount();
    });

    it("does not duplicate announcements while the panel is open, and clears stale text on open or clear", async () => {
        const logStore = useLogStore();
        const navigationStore = useNavigationStore();
        const wrapper = mountPanel();
        const announcer = host.querySelector('.sr-only[aria-live="polite"]');

        logStore.add("while closed");
        await nextTick();
        expect(announcer?.textContent?.trim()).toBe("while closed");

        navigationStore.logPanelOpen = true;
        await nextTick();
        expect(announcer?.textContent?.trim()).toBe("");

        logStore.add("while open");
        await nextTick();
        expect(announcer?.textContent?.trim()).toBe("");

        navigationStore.logPanelOpen = false;
        await nextTick();
        logStore.add("closed again");
        await nextTick();
        expect(announcer?.textContent?.trim()).toBe("closed again");

        logStore.clear();
        await nextTick();
        expect(announcer?.textContent?.trim()).toBe("");

        wrapper.unmount();
    });
});
