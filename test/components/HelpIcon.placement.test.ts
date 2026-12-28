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

import { globSync, readFileSync } from "node:fs";
import { parse } from "@vue/compiler-sfc";
import { describe, expect, it } from "vitest";

interface TemplateNode {
    tag?: string;
    children?: unknown;
    loc: { start: { line: number } };
}

function helpIconsInButtons(source: string) {
    const lines: number[] = [];

    const visit = (node: TemplateNode, inButton: boolean) => {
        if (inButton && node.tag === "HelpIcon") {
            lines.push(node.loc.start.line);
        }
        if (Array.isArray(node.children)) {
            const nested = inButton || node.tag === "UButton" || node.tag === "button";
            node.children.forEach((child: TemplateNode) => visit(child, nested));
        }
    };

    const ast = parse(source).descriptor.template?.ast;
    if (ast) {
        visit(ast, false);
    }
    return lines;
}

describe("HelpIcon placement", () => {
    it.each([
        `<UButton><template #trailing><HelpIcon text="a" /></template></UButton>`,
        `<button><HelpIcon text="a" /></button>`,
    ])("finds the help icon in %s", (template) => {
        expect(helpIconsInButtons(`<template>${template}</template>`)).toEqual([1]);
    });

    it("has no help icon inside a button element in any component", () => {
        const sources = globSync("src/**/*.vue")
            .map((file) => ({ file, source: readFileSync(file, "utf8") }))
            .filter(({ source }) => source.includes("<HelpIcon"));
        expect(sources.length).toBeGreaterThan(0);

        const nested = sources.flatMap(({ file, source }) =>
            helpIconsInButtons(source).map((line) => `${file}:${line}`),
        );

        expect(nested).toEqual([]);
    });
});
