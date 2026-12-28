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

/** The part of JSON Schema (draft-07) that the app's bundled schemas use. */
export interface JsonSchema {
    type?: JsonType | JsonType[];
    required?: string[];
    properties?: Record<string, JsonSchema>;
    items?: JsonSchema;
    pattern?: string;
}

type JsonType = "object" | "array" | "string" | "boolean" | "integer" | "number" | "null";

const ANNOTATION_KEYWORDS = new Set([
    "$id",
    "$schema",
    "$comment",
    "title",
    "description",
    "default",
    "examples",
    "definitions",
]);
const ASSERTION_KEYWORDS = new Set(["type", "required", "properties", "items", "pattern"]);

function hasType(value: unknown, type: JsonType): boolean {
    switch (type) {
        case "object":
            return typeof value === "object" && value !== null && !Array.isArray(value);
        case "array":
            return Array.isArray(value);
        case "integer":
            return Number.isInteger(value);
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "null":
            return value === null;
        default:
            return typeof value === type;
    }
}

function assertSupported(schema: JsonSchema, path: string) {
    for (const keyword of Object.keys(schema)) {
        if (!ASSERTION_KEYWORDS.has(keyword) && !ANNOTATION_KEYWORDS.has(keyword)) {
            throw new Error(`Unsupported JSON Schema keyword "${keyword}" at ${path}`);
        }
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
        assertSupported(propertySchema, `${path}/properties/${key}`);
    }
    if (schema.items !== undefined) {
        assertSupported(schema.items, `${path}/items`);
    }
}

function validate(schema: JsonSchema, value: unknown, path: string): string | undefined {
    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some((type) => hasType(value, type))) {
            return `${path}: expected ${types.join(" or ")}`;
        }
    }

    if (schema.pattern !== undefined && typeof value === "string" && !new RegExp(schema.pattern, "u").test(value)) {
        return `${path}: does not match ${schema.pattern}`;
    }

    if (hasType(value, "object")) {
        const object = value as Record<string, unknown>;
        for (const key of schema.required ?? []) {
            if (!Object.hasOwn(object, key)) {
                return `${path}: missing ${key}`;
            }
        }
        for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
            if (Object.hasOwn(object, key)) {
                const error = validate(propertySchema, object[key], `${path}/${key}`);
                if (error) {
                    return error;
                }
            }
        }
    }

    if (schema.items !== undefined && Array.isArray(value)) {
        for (const [index, item] of value.entries()) {
            const error = validate(schema.items, item, `${path}/${index}`);
            if (error) {
                return error;
            }
        }
    }

    return undefined;
}

/**
 * Validates `value` against `schema` without code generation, so it runs under a CSP without 'unsafe-eval'.
 * Throws when the schema uses a keyword outside this subset, so a new schema cannot pass by accident.
 * @returns a description of the first violation, or undefined when `value` is valid
 */
export function validateJsonSchema(schema: JsonSchema, value: unknown): string | undefined {
    assertSupported(schema, "#");
    return validate(schema, value, "#");
}
