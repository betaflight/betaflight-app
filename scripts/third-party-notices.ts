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

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { parse } from "postcss";
import { normalizePath, type Plugin } from "vite";
import type { PWAIntegration, VitePWAOptions } from "vite-plugin-pwa";
import lucide from "@iconify-json/lucide/package.json" with { type: "json" };

type Notice = { name: string; version: string; identifier?: string; text?: string };

function read(file: string) {
    return readFileSync(resolve(import.meta.dirname, "../node_modules", file), "utf8").trim();
}

function sourceNotice(file: string, pattern: RegExp) {
    const notice = read(file).match(pattern)?.[0].trim();
    if (!notice) throw new Error(`Missing copyright notice in ${file}`);
    return notice;
}

// Vite reads only the first licence file. Some packages split the terms across files
// or publish an SPDX summary or README notice instead of the licence text.
function terms({ name, text }: Notice) {
    if (!text && name !== "short-unique-id") throw new Error(`Missing licence text for ${name}`);
    switch (name) {
        case "short-unique-id": {
            if (text) return [text];
            const notice = read("short-unique-id/README.md").split("## License").at(1)?.trim();
            if (!notice) throw new Error("Missing short-unique-id copyright notice");
            return [notice, read("@tauri-apps/api/LICENSE_APACHE-2.0")];
        }
        case "@tauri-apps/api":
            return [
                sourceNotice("@tauri-apps/api/core.js", /^\/\/ Copyright .+$/m),
                read("@tauri-apps/api/LICENSE_APACHE-2.0"),
                read("@tauri-apps/api/LICENSE_MIT"),
                sourceNotice("@tauri-apps/api/external/tslib/tslib.es6.js", /^\/\*[\s\S]*?\*\//),
            ];
        case "@tauri-apps/plugin-dialog":
        case "@tauri-apps/plugin-fs": {
            const credit = sourceNotice(`${name}/dist-js/index.js`, /^\/\/ Copyright .+$/m);
            return [credit, text, read("@tauri-apps/api/LICENSE_APACHE-2.0")];
        }
        case "@internationalized/number":
            return [
                text,
                sourceNotice(
                    "@internationalized/number/dist/private/NumberParser.mjs",
                    /\/\*\s*\* Copyright [\s\S]*?\*\//,
                ),
            ];
        case "ol":
            return [
                text,
                sourceNotice("ol/geom/flat/contains.js", /\/\/ Copyright .*softSurfer.*(?:\r?\n *\/\/.*)*/),
                sourceNotice("ol/geom/flat/simplify.js", /\/\/ Based on simplify-js.*(?:\r?\n\/\/.*)*/),
                sourceNotice("ol/proj/utm.js", /\* Adapted from .*\/utm\r?\n \* Copyright .*/),
            ];
        case "dompurify": {
            // The ESM file embeds Babel helpers that are invisible to Vite's package scan.
            const headers = read("dompurify/dist/purify.es.mjs").match(/^\/\*!.+?\*\/$/gm) ?? [];
            if (!headers.some((line) => line.includes("@license DOMPurify"))) {
                throw new Error("Missing DOMPurify licence header");
            }
            const licences = [read("dompurify/LICENSE"), read("dompurify/LICENSE-MPL")];
            if (headers.some((line) => line.includes("babel-helpers/LICENSE"))) {
                licences.push(read("@babel/helpers/LICENSE"));
            }
            return [...headers, ...licences];
        }
        case "pako": {
            const header = read("pako/lib/zlib/deflate.js").match(/^\/\/[^\n]*(?:\n\/\/[^\n]*)*/m)?.[0];
            if (!header?.includes("source distribution.")) throw new Error("Missing pako zlib notice");
            return [text, header];
        }
        case "tailwind-merge":
            return [
                text,
                sourceNotice(
                    "tailwind-merge/dist/bundle-mjs.mjs",
                    /\/\*\*\s*\* The code in this file is copied from .*\/clsx\b[\s\S]*?\*\//,
                ),
            ];
        case "vite": {
            // The preload helper ships without the build tool's bundled dependencies.
            const core = text?.match(/^([\s\S]+?)\n# Licenses of bundled dependencies/)?.[1].trim();
            if (!core) throw new Error("Missing Vite core licence");
            return [core];
        }
        default:
            return [text];
    }
}

function includePackage(notices: Notice[], dir: string, file = "LICENSE", header?: string) {
    const { name, version, license } = JSON.parse(read(`${dir}/package.json`));
    if (notices.some((entry) => entry.name === name && entry.version === version)) return;
    const text = read(`${dir}/${file}`);
    notices.push({ name, version, identifier: license, text: header ? `${header}\n\n${text}` : text });
}

// generateSW bundles precacheAndRoute separately after Vite writes the notices.
// Resolve its runtime from the generator, not the version markers in the minified JS.
function includePrecacheRuntime(notices: Notice[], inlineWorkboxRuntime = false) {
    const pwa = createRequire(import.meta.resolve("vite-plugin-pwa"));
    const generator = createRequire(pwa.resolve("workbox-build"));
    const precaching = generator.resolve("workbox-precaching/package.json");
    const runtime = createRequire(precaching);
    includePackage(notices, dirname(precaching));
    for (const name of ["workbox-core", "workbox-routing", "workbox-strategies"]) {
        includePackage(notices, dirname(runtime.resolve(`${name}/package.json`)));
    }
    // For a separate runtime, workbox-build prepends this package's AMD loader to sw.js.
    if (!inlineWorkboxRuntime) {
        const dir = dirname(generator.resolve("@trickfilm400/rollup-plugin-off-main-thread/package.json"));
        const header = sourceNotice(`${dir}/loader.ejs`, /^\/\*\*[\s\S]*?\*\//);
        includePackage(notices, dir, "LICENSE", header);
    }
}

export function thirdPartyNotices(): Plugin<PWAIntegration> {
    const fileName = "THIRD-PARTY-NOTICES.json";
    const styles = new Map<string, Set<string>>();
    let pwa: Partial<VitePWAOptions> | undefined;
    return {
        name: "third-party-notices",
        apply: "build",
        api: {
            configureOptions(_, options) {
                pwa = options;
            },
        },
        config: () => ({ build: { license: { fileName } } }),
        // Tailwind inlines CSS imports before Vite collects chunk module IDs.
        transform: {
            order: "pre",
            filter: { id: /\.css$/ },
            handler(code, id) {
                const imports = new Set<string>();
                if (code.includes("@import")) {
                    parse(code).walkAtRules("import", ({ params }) => {
                        const name = params.match(/^["'](tailwindcss|@nuxt\/ui)["']/)?.[1];
                        if (name) imports.add(name);
                    });
                }
                styles.set(id, imports);
            },
        },
        generateBundle: {
            order: "post",
            handler(_, bundle) {
                const asset = bundle[fileName];
                if (asset?.type !== "asset" || typeof asset.source !== "string") {
                    this.error("Missing Vite licence metadata");
                }
                const notices: Notice[] = JSON.parse(asset.source);
                // Nuxt UI inlines Lucide, so use the package, not its private virtual ID. Iconify points to
                // https://github.com/lucide-icons/lucide/blob/main/LICENSE but omits the file.
                if (notices.some(({ name }) => name === "@nuxt/ui")) {
                    notices.push({
                        name: lucide.name,
                        version: lucide.version,
                        text: readFileSync(resolve(import.meta.dirname, "licenses/lucide.txt"), "utf8"),
                    });
                }
                const config = this.environment.config;
                // A CSS entry can be emitted as an asset without a JavaScript chunk.
                for (const file of Object.values(bundle)) {
                    if (file.type === "asset" && !file.fileName.endsWith(".css")) continue;
                    const ids =
                        file.type === "chunk"
                            ? file.moduleIds
                            : file.originalFileNames.map((path) => normalizePath(resolve(config.root, path)));
                    for (const id of ids) {
                        // These virtual modules ship client code outside Vite's node_modules scan.
                        if (id.startsWith("/@vite-plugin-pwa/virtual:pwa-register")) {
                            includePackage(notices, "vite-plugin-pwa");
                        }
                        if (id === "\0vite/preload-helper.js") includePackage(notices, "vite", "LICENSE.md");
                        for (const name of styles.get(id) ?? []) {
                            includePackage(notices, name, name === "@nuxt/ui" ? "LICENSE.md" : "LICENSE");
                        }
                    }
                }
                if (
                    pwa &&
                    !config.build.ssr &&
                    !pwa.disable &&
                    !pwa.selfDestroying &&
                    pwa.strategies !== "injectManifest"
                ) {
                    includePrecacheRuntime(notices, pwa.workbox?.inlineWorkboxRuntime);
                }
                const sections = notices.map((notice) => {
                    const { name, version, identifier } = notice;
                    const title = `${name}@${version}${identifier ? ` (${identifier})` : ""}`;
                    return [title, ...terms(notice)].join("\n\n");
                });
                delete bundle[fileName];
                this.emitFile({ type: "asset", fileName: "THIRD-PARTY-NOTICES.txt", source: sections.join("\n\n") });
            },
        },
    };
}
