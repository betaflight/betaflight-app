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

import { createApp, h, nextTick, reactive, type App, type Component } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "reka-ui";
import UiBox from "../../src/components/elements/UiBox.vue";

interface Mounted {
    container: HTMLElement;
    app: App;
    props: Record<string, unknown>;
    setProps(nextProps: Record<string, unknown>): Promise<void>;
    unmount(): void;
}

function mountWithProps(component: Component, initialProps: Record<string, unknown>): Mounted {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const props = reactive({ ...initialProps });

    const app = createApp({
        render() {
            // A help icon's tooltip needs the provider that the app has around every page.
            return h(TooltipProvider, null, { default: () => h(component, { ...props }) });
        },
    });

    app.config.globalProperties.$t = ((key: string) => key) as typeof app.config.globalProperties.$t;
    app.mount(container);

    return {
        container,
        app,
        props,
        async setProps(nextProps) {
            Object.assign(props, nextProps);
            await nextTick();
            await nextTick();
        },
        unmount() {
            app.unmount();
            container.remove();
        },
    };
}

describe("UiBox collapsible behaviour", () => {
    let wrapper: Mounted | null;

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        vi.unstubAllGlobals();
        document.body.innerHTML = "";
    });

    it("shows body by default when collapsible is false", async () => {
        wrapper = mountWithProps(UiBox, { title: "Test Box", collapsible: false });
        await nextTick();

        // The body slot container uses v-show, so it is present in the DOM.
        // v-show sets display:none when hidden; when shown it should not have display:none.
        const bodies = wrapper.container.querySelectorAll<HTMLElement>("div");
        // Find the body div: it has no v-if removal, just v-show
        // When collapsible=false the condition !collapsible||isOpen is always true
        const hiddenBodies = Array.from(bodies).filter((el) => el.style.display === "none");
        expect(hiddenBodies).toHaveLength(0);
    });

    it("hides body when collapsible=true and defaultOpen=false", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Collapsed Box",
            collapsible: true,
            defaultOpen: false,
        });
        await nextTick();

        const hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies.length).toBeGreaterThan(0);
    });

    it("shows body when collapsible=true and defaultOpen=true", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Open Box",
            collapsible: true,
            defaultOpen: true,
        });
        await nextTick();

        const hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies).toHaveLength(0);
    });

    it("toggles body open when the title pill is clicked while collapsed", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Toggle Box",
            collapsible: true,
            defaultOpen: false,
        });
        await nextTick();

        // Confirm initially hidden
        let hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies.length).toBeGreaterThan(0);

        // Click the title pill. When collapsed it is rendered in normal flow
        // (relative, not absolute) so it stays visible, hence select by role.
        const pill = wrapper.container.querySelector<HTMLElement>("[role='button']");
        expect(pill).toBeTruthy();
        pill!.click();
        await nextTick();

        hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies).toHaveLength(0);
    });

    it("toggles body closed when the title pill is clicked while open", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Toggle Close",
            collapsible: true,
            defaultOpen: true,
        });
        await nextTick();

        // Collapsible pill is a button regardless of open/closed state.
        const pill = wrapper.container.querySelector<HTMLElement>("[role='button']");
        pill!.click();
        await nextTick();

        const hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies.length).toBeGreaterThan(0);
    });

    it("does not toggle when non-collapsible title pill is clicked", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Non-collapsible",
            collapsible: false,
        });
        await nextTick();

        // Non-collapsible pills carry no role="button", so select by the
        // (always-absolute) positioning class here.
        const pill = wrapper.container.querySelector<HTMLElement>("div[class*='absolute']");
        pill!.click();
        await nextTick();

        // Body should still be visible — no toggle happened
        const hiddenBodies = Array.from(wrapper.container.querySelectorAll<HTMLElement>("div")).filter(
            (el) => el.style.display === "none",
        );
        expect(hiddenBodies).toHaveLength(0);
    });

    it("keeps border-2 transparent while collapsed (stable geometry) and colours it when open", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Border Test",
            collapsible: true,
            defaultOpen: false,
        });
        await nextTick();

        // border-2 is always present so the box geometry — and the title pill
        // anchored inside it — does not shift on toggle; collapsed = transparent.
        const outerDiv = wrapper.container.querySelector<HTMLElement>("div.relative.rounded-lg");
        expect(outerDiv).toBeTruthy();
        expect(outerDiv!.classList.contains("border-2")).toBe(true);
        expect(outerDiv!.classList.contains("border-transparent")).toBe(true);

        // Open it
        const pill = wrapper.container.querySelector<HTMLElement>("[role='button']");
        pill!.click();
        await nextTick();

        // When open, the transparent border is replaced by the coloured border.
        expect(outerDiv!.classList.contains("border-2")).toBe(true);
        expect(outerDiv!.classList.contains("border-transparent")).toBe(false);
    });

    it("sizes a collapsed box by its title pill and keeps the pill on the top border", async () => {
        wrapper = mountWithProps(UiBox, {
            title: "Pill Position",
            collapsible: true,
            defaultOpen: false,
        });
        await nextTick();

        // Collapsed: the pill is in flow, so a w-fit box keeps the pill's width instead of
        // shrinking to its border and leaving the pill to be clipped by a scrolling parent.
        // ml-4 plus the -50% lift puts it where the absolute legend sits when open.
        let pill = wrapper.container.querySelector<HTMLElement>("[data-ui-box-pill]");
        expect(pill!.classList.contains("absolute")).toBe(false);
        expect(pill!.classList.contains("ml-4")).toBe(true);
        expect(pill!.classList.contains("translate-y-[-50%]")).toBe(true);

        pill!.click();
        await nextTick();

        // Open: the legend straddles the top border.
        pill = wrapper.container.querySelector<HTMLElement>("[data-ui-box-pill]");
        expect(pill!.classList.contains("absolute")).toBe(true);
        expect(pill!.classList.contains("top-0")).toBe(true);
        expect(pill!.classList.contains("left-4")).toBe(true);
        expect(pill!.classList.contains("translate-y-[-50%]")).toBe(true);
    });

    it("keeps the help icon out of the button that opens and closes the box", async () => {
        // The help's tooltip, once open, watches its size.
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        wrapper = mountWithProps(UiBox, { title: "Settings", help: "What these are", collapsible: true });
        await nextTick();

        // One control inside another has no clear name or role: the title is the button, the help
        // icon sits beside it, and both are in the pill.
        const toggle = wrapper.container.querySelector<HTMLElement>("[data-ui-box-toggle]");
        const help = wrapper.container.querySelector<HTMLElement>('[data-testid="help-icon"]');
        const pill = wrapper.container.querySelector<HTMLElement>("[data-ui-box-pill]");
        expect(toggle!.getAttribute("role")).toBe("button");
        expect(toggle!.getAttribute("tabindex")).toBe("0");
        expect(toggle!.textContent).toBe("Settings");
        expect(help).toBeTruthy();
        expect(toggle!.contains(help)).toBe(false);
        expect(pill!.contains(toggle)).toBe(true);
        expect(pill!.contains(help)).toBe(true);
        expect(pill!.hasAttribute("role")).toBe(false);

        // The keyboard opens and closes it from the title; the help icon's keys stay its own.
        expect(toggle!.getAttribute("aria-expanded")).toBe("true");
        toggle!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await nextTick();
        expect(toggle!.getAttribute("aria-expanded")).toBe("false");
        help!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        help!.click();
        await nextTick();
        expect(toggle!.getAttribute("aria-expanded")).toBe("false");
        // A click anywhere else on the pill still does.
        pill!.click();
        await nextTick();
        expect(toggle!.getAttribute("aria-expanded")).toBe("true");
    });

    it("does not render spacer div when not collapsible", async () => {
        wrapper = mountWithProps(UiBox, { title: "No Spacer", collapsible: false });
        await nextTick();

        const spacer = wrapper.container.querySelector<HTMLElement>("div.pb-2");
        expect(spacer).toBeNull();
    });

    it("renders collapsible pill (role=button) only when collapsible", async () => {
        // collapsible=true: the pill div gets role="button" and aria-expanded
        wrapper = mountWithProps(UiBox, {
            title: "With Chevron",
            collapsible: true,
            defaultOpen: true,
        });
        await nextTick();

        const collapsiblePill = wrapper.container.querySelector<HTMLElement>("[role='button']");
        expect(collapsiblePill).toBeTruthy();
        expect(collapsiblePill!.getAttribute("aria-expanded")).toBe("true");
        wrapper.unmount();
        wrapper = null;

        // collapsible=false: no role="button" on the pill
        const wrapper2 = mountWithProps(UiBox, {
            title: "No Chevron",
            collapsible: false,
        });
        await nextTick();

        const nonCollapsiblePill = wrapper2.container.querySelector<HTMLElement>("[role='button']");
        expect(nonCollapsiblePill).toBeNull();
        wrapper2.unmount();
    });
});
