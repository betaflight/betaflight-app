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

// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { build, normalizePath } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { expect, it } from "vitest";
import { thirdPartyNotices } from "../../scripts/third-party-notices";

it("ships the notices of bundled dependencies, including lazy imports and split licences", async () => {
    const result = await build({
        configFile: false,
        logLevel: "silent",
        plugins: [
            thirdPartyNotices(),
            VitePWA({ disable: true }),
            {
                name: "fixture",
                resolveId: (id) => (id === "entry" || id === "virtual:renamed-icons" ? id : null),
                load(id) {
                    if (id === "virtual:renamed-icons") return 'export const icon = "arrow-down"';
                    if (id !== "entry") return null;
                    return `export { default as uid } from "short-unique-id";
                            export { registerSW } from "virtual:pwa-register";
                            export { twJoin } from "tailwind-merge";
                            export { deflate } from "pako";
                            export { icon } from "virtual:renamed-icons";
                            export { formatFileSize } from "@nuxt/ui/utils/file";
                            export { default as purify } from "dompurify";
                            export { open } from "@tauri-apps/plugin-dialog";
                            export { readFile } from "@tauri-apps/plugin-fs";
                            export { NumberParser } from "@internationalized/number";
                            export { linearRingContainsXY } from "ol/geom/flat/contains.js";
                            export { douglasPeucker } from "ol/geom/flat/simplify.js";
                            export { zoneFromCode } from "ol/proj/utm.js";
                            export const countries = () => import("@rapideditor/country-coder");`;
                },
            },
        ],
        build: { write: false, rolldownOptions: { input: "entry", preserveEntrySignatures: "strict" } },
    });

    if (!("output" in result)) throw new Error("Expected a single Vite output");
    const asset = result.output.find((file) => file.fileName === "THIRD-PARTY-NOTICES.txt");
    if (asset?.type !== "asset") throw new Error("Missing third-party notices");
    const sections = String(asset.source).split(/\n\n(?=\S+@\d+\.)/);
    const section = (name: string) => sections.find((part) => part.startsWith(`${name}@`)) ?? "";
    const check = (name: string, credit: string) => expect.soft(section(name).includes(credit), name).toBe(true);
    check(
        "@rapideditor/country-coder",
        readFileSync("node_modules/@rapideditor/country-coder/LICENSE.md", "utf8").trim(),
    );
    check("short-unique-id", "Short Unique ID Contributors");
    check("short-unique-id", "END OF TERMS AND CONDITIONS");
    expectNotice(String(asset.source), "vite-plugin-pwa");
    check(
        "vite",
        readFileSync("node_modules/vite/LICENSE.md", "utf8").split("# Licenses of bundled dependencies")[0].trim(),
    );
    expect(section("vite")).not.toContain("# Licenses of bundled dependencies");
    check("tailwind-merge", readFileSync("node_modules/tailwind-merge/LICENSE.md", "utf8").trim());
    check("tailwind-merge", "Copyright (c) Luke Edwards");
    check("pako", readFileSync("node_modules/pako/LICENSE", "utf8").trim());
    check("pako", "Jean-loup Gailly and Mark Adler");
    check("pako", "This notice may not be removed or altered from any source distribution.");
    for (const plugin of ["@tauri-apps/plugin-dialog", "@tauri-apps/plugin-fs"]) {
        check(plugin, "2019-2023 Tauri Programme within The Commons Conservancy");
    }
    check("@tauri-apps/api", "2019-2024 Tauri Programme within The Commons Conservancy");
    check("@tauri-apps/api", "Copyright (c) Microsoft Corporation.");
    check("@internationalized/number", "Copyright 2020 Adobe.");
    check("ol", "softSurfer, 2012 Dan Sunday");
    check("ol", "Copyright (c) 2012, Vladimir Agafonkin");
    check("ol", "Tobias Bieniek");
    check("dompurify", "Cure53 and other contributors");
    check("dompurify", readFileSync("node_modules/@babel/helpers/LICENSE", "utf8").trim());
    check("@iconify-json/lucide", "Lucide Icons and Contributors");
    check("@iconify-json/lucide", "Cole Bemis");
    expect(section("leaflet")).toBe("");
    expect(section("tailwindcss")).toBe("");
});

function expectNotice(notices: string, name: string, file = "LICENSE") {
    const { version } = JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8"));
    const sections = notices.split(/\n\n(?=\S+@\d+\.)/).filter((part) => part.startsWith(`${name}@`));
    expect.soft(sections, name).toHaveLength(1);
    expect
        .soft(sections[0], name)
        .toBe(`${name}@${version} (MIT)\n\n${readFileSync(`node_modules/${name}/${file}`, "utf8").trim()}`);
}

it.each(["styles", "entry", "mixed", "plain"])("reports only bundled CSS imports for a %s input", async (input) => {
    const css = normalizePath(resolve("test/fixture.css"));
    const plain = normalizePath(resolve("test/plain.css"));
    const result = await build({
        root: resolve("test"),
        configFile: false,
        logLevel: "silent",
        plugins: [
            thirdPartyNotices(),
            tailwindcss(),
            {
                name: "styles",
                async buildStart() {
                    // Transform an unreferenced stylesheet without shipping it.
                    if (input === "plain") await this.load({ id: css });
                },
                resolveId(id) {
                    if (id === "styles") return css;
                    if (id === "plain") return plain;
                    if (id === input) return id;
                },
                load(id) {
                    if (id === plain) return '/* @import "tailwindcss"; */ body { margin: 0 }';
                    if (id === "entry") return 'import "styles"';
                    if (id === "mixed")
                        return `import "styles";
                        import colors from "tailwindcss/colors";
                        import { formatFileSize } from "@nuxt/ui/utils/file";
                        console.log(colors, formatFileSize(1));`;
                    if (id === css) return '@import "tailwindcss" source(none); @import "@nuxt/ui";';
                },
            },
        ],
        resolve: { alias: { "#build/ui.css": resolve("node_modules/@nuxt/ui/.nuxt/ui.static.css") } },
        build: { write: false, rolldownOptions: { input: input === "mixed" ? ["mixed", "styles"] : input } },
    });
    if (!("output" in result)) throw new Error("Expected a single Vite output");
    const styles = result.output.find((file) => file.fileName.endsWith(".css"));
    const asset = result.output.find((file) => file.fileName === "THIRD-PARTY-NOTICES.txt");
    if (asset?.type !== "asset") throw new Error("Missing third-party notices");
    const notices = String(asset.source);
    if (input === "plain") {
        expect(styles?.type === "asset" && styles.source).toContain("margin:0");
        expect(notices).toBe("");
        return;
    }
    expect(styles?.type === "asset" && styles.source).toContain("--ui-header-height");
    expectNotice(notices, "tailwindcss");
    expectNotice(notices, "@nuxt/ui", "LICENSE.md");
    if (input !== "mixed") expect(notices).not.toContain("@iconify-json/lucide@");
    expect(notices).not.toContain("workbox-");
});

it.each(["external", "inline", "disabled"])(
    "reports the shipped Workbox runtime and loader (%s)",
    async (mode) => {
        const outDir = mkdtempSync(join(tmpdir(), "notice-pwa-"));
        const plugin = thirdPartyNotices();
        try {
            await build({
                configFile: false,
                logLevel: "silent",
                publicDir: false,
                plugins: [
                    plugin,
                    VitePWA({
                        integration: plugin.api,
                        disable: mode === "disabled",
                        manifest: false,
                        workbox: {
                            globPatterns: ["**/*.js", "THIRD-PARTY-NOTICES.txt"],
                            inlineWorkboxRuntime: mode === "inline" ? true : undefined,
                        },
                    }),
                ],
                build: { outDir, rolldownOptions: { input: "data:text/javascript,console.log(1)" } },
            });
            const files = readdirSync(outDir);
            const runtime = files.find((name) => /^workbox-.*\.js$/.test(name));
            const notices = readFileSync(join(outDir, "THIRD-PARTY-NOTICES.txt"), "utf8");
            const loader = "@trickfilm400/rollup-plugin-off-main-thread";
            expect(Boolean(runtime)).toBe(mode === "external");
            if (mode === "disabled") {
                expect(files).not.toContain("sw.js");
                expect(notices).toBe("");
                return;
            }
            const worker = readFileSync(join(outDir, "sw.js"), "utf8");
            expect(/self\.define\s*=/.test(worker)).toBe(mode === "external");
            if (mode === "external") {
                const pwa = createRequire(import.meta.resolve("vite-plugin-pwa"));
                const generator = createRequire(pwa.resolve("workbox-build"));
                const dir = dirname(generator.resolve(`${loader}/package.json`));
                const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
                const header = readFileSync(join(dir, "loader.ejs"), "utf8").match(/^\/\*\*[\s\S]*?\*\//)?.[0];
                const license = readFileSync(join(dir, "LICENSE"), "utf8").trim();
                expect(header).toContain("Google Inc. All Rights Reserved.");
                expect(notices.split(`${loader}@`)).toHaveLength(2);
                expect(notices).toContain(`${loader}@${version} (Apache-2.0)\n\n${header}\n\n${license}`);
            } else {
                expect(notices).not.toContain(loader);
            }
            const code = runtime ? readFileSync(join(outDir, runtime), "utf8") : worker;
            const packages = [...code.matchAll(/workbox:([\w-]+):/g)].map((match) => `workbox-${match[1]}`);
            expect(packages).toContain("workbox-precaching");
            for (const name of packages) expectNotice(notices, name);
            expect(notices.match(/^workbox-[\w-]+(?=@)/gm)?.sort()).toEqual(packages.sort());
            expect(notices).not.toMatch(/tailwindcss@|@nuxt\/ui@|vite-plugin-pwa@|vite@/);
            const revision = createHash("md5").update(notices).digest("hex");
            expect(worker.match(/THIRD-PARTY-NOTICES\.txt",\s*"?revision"?:\s*"([^"]+)"/)?.[1]).toBe(revision);
        } finally {
            rmSync(outDir, { recursive: true, force: true });
        }
    },
    15000,
);
