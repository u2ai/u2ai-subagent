/**
 * @file src/config/namespaces.js
 * @module config/namespaces
 * @purpose The namespaces of the house: what every system of the house brings to the sub-agent.
 *
 *   A sub-agent carries no role of its own: everything it is comes from the parent. Until now
 *   the parent could only hand over **names** — the tools it may call — and the sub-agent
 *   showed the model a blank spec for each of them, so the model guessed the arguments.
 *
 *   A **namespace** is a named registry that a system hands over whole:
 *
 *   - **roles** — the roles of the system: the instructions and the schema of the answer.
 *     The role of the sub-agent is then a thin thing: the *executor*, and the contract
 *     lives in the namespace of the system it belongs to.
 *   - **tools** — the specifications of the tools: the description and the schema of the
 *     arguments, and whether the tool writes.
 *   - **facilities** — the calls of the system for Code Mode.
 *   - **data** — the texts the system shares: the notes, the maps, the contracts.
 *
 *   Two systems may bring the same tool: the first namespace wins, and the second one is
 *   left alone — a tool that means two things at once is a tool nobody can call.
 *
 *   The classification of a tool is **part of the namespace**, not a list in the code of the
 *   gate: a tool the house does not know is a tool that acts (the gate opens for it), but it
 *   does not write by itself — the parent decides that.
 *
 * @depends shared/utils
 * @usedBy config/spec, agent/core, agent/tools, agent/gate
 * @exports DEFAULT_NAMESPACE, normalizeNamespaces, namespaceNames, namespaceOf,
 *          toolsOfNamespaces, rolesOfNamespaces, facilitiesOfNamespaces, dataOfNamespaces,
 *          writeToolsOfNamespaces, toolRegistry, roleContractOf, specNamespaces
 * @ai.tags subagent, namespaces, registry
 * @ai.hint pure
 */

import { boolOf, listOf, recordOf, textOf, unique } from '../shared/utils.js';

/**
 * The name of the namespace that carries what the parent brings itself.
 *
 * A parent that names no namespace still has its own tools — they live in this one.
 */
export const DEFAULT_NAMESPACE = 'default';

/**
 * Normalize the namespaces of a spec.
 *
 * Every field has a default, and the wrong type never throws: a spec that names no
 * namespace is a spec of nothing, and the caller finds it out by the report.
 *
 * The shape of one namespace:
 *
 * ```js
 * {
 *   roles: { '<role>': { instructions, schema, schemaName } },
 *   tools: { '<tool>': { description, parameters, write } },
 *   facilities: ['<namespace>.<member>', ...],
 *   data: { '<key>': '<text>' },
 * }
 * ```
 *
 * @param {unknown} value the namespaces as the parent wrote them
 * @returns {Record<string, { roles: object, tools: object, facilities: string[], data: object }>}
 * @exports
 * @ai.hint pure
 */
export function normalizeNamespaces(value) {
    const source = recordOf(value);
    const out = {};
    for (const [name, raw] of Object.entries(source)) {
        const key = textOf(name).trim();
        if (!key) continue;
        const space = recordOf(raw);
        out[key] = {
            roles: normalizeRoles(space.roles),
            tools: normalizeTools(space.tools),
            facilities: unique(listOf(space.facilities)),
            data: normalizeData(space.data),
        };
    }
    return out;
}

/**
 * The roles of a namespace: the instructions and the schema of the answer.
 *
 * @param {unknown} value
 * @returns {Record<string, { instructions: string, schema: object|null, schemaName: string }>}
 * @ai.hint pure
 */
function normalizeRoles(value) {
    const source = recordOf(value);
    const out = {};
    for (const [name, raw] of Object.entries(source)) {
        const key = textOf(name).trim();
        if (!key) continue;
        const role = recordOf(raw);
        const schema = recordOf(role.schema);
        out[key] = {
            instructions: textOf(role.instructions),
            schema: Object.keys(schema).length ? schema : null,
            schemaName: textOf(role.schemaName).trim() || 'response',
        };
    }
    return out;
}

/**
 * The tools of a namespace: the description, the schema of the arguments and whether the
 * tool writes.
 *
 * @param {unknown} value
 * @returns {Record<string, { description: string, parameters: object|null, write: boolean }>}
 * @ai.hint pure
 */
function normalizeTools(value) {
    const source = recordOf(value);
    const out = {};
    for (const [name, raw] of Object.entries(source)) {
        const key = textOf(name).trim();
        if (!key) continue;
        const tool = recordOf(raw);
        const parameters = recordOf(tool.parameters);
        out[key] = {
            description: textOf(tool.description),
            parameters: Object.keys(parameters).length ? parameters : null,
            write: boolOf(tool.write, false),
        };
    }
    return out;
}

/**
 * The data of a namespace: the texts the system shares.
 *
 * @param {unknown} value
 * @returns {Record<string, string>}
 * @ai.hint pure
 */
function normalizeData(value) {
    const source = recordOf(value);
    const out = {};
    for (const [key, raw] of Object.entries(source)) {
        const name = textOf(key).trim();
        if (!name) continue;
        const text = textOf(raw);
        if (text) out[name] = text;
    }
    return out;
}

/**
 * The namespaces of a spec.
 *
 * @param {object} spec the spec of the sub-agent
 * @returns {Record<string, object>}
 * @exports
 * @ai.hint pure
 */
export function specNamespaces(spec) {
    return normalizeNamespaces(spec?.namespaces);
}

/**
 * The names of the namespaces, in the order of their first appearance.
 *
 * @param {object} spec
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function namespaceNames(spec) {
    return Object.keys(specNamespaces(spec));
}

/**
 * The namespace a tool belongs to.
 *
 * @param {object} spec
 * @param {string} name the name of the tool
 * @returns {string|null} the name of the namespace, or null when the tool is in none
 * @exports
 * @ai.hint pure
 */
export function namespaceOf(spec, name) {
    const tool = textOf(name).trim();
    if (!tool) return null;
    for (const [space, entry] of Object.entries(specNamespaces(spec))) {
        if (Object.hasOwn(entry.tools, tool)) return space;
    }
    return null;
}

/**
 * The contract of a role: the instructions and the schema of the answer.
 *
 * The role of the spec may be an **executor**: it names the role it speaks, and the
 * contract of that role lives in the namespace of the system it belongs to. The name of
 * the role may carry the namespace (`images:planner`), and then the namespace is taken
 * from it.
 *
 * @param {object} spec
 * @param {string} name the name of the role
 * @returns {{ name: string, namespace: string, instructions: string, schema: object|null,
 *   schemaName: string }|null}
 * @exports
 * @ai.hint pure
 */
export function roleContractOf(spec, name) {
    const role = textOf(name).trim();
    if (!role) return null;
    const spaces = specNamespaces(spec);
    // The name may carry the namespace: `images:planner`.
    const colon = role.indexOf(':');
    if (colon > 0) {
        const space = role.slice(0, colon).trim();
        const short = role.slice(colon + 1).trim();
        const contract = spaces[space]?.roles?.[short];
        if (contract) return { name: short, namespace: space, ...contract };
    }
    for (const [space, entry] of Object.entries(spaces)) {
        const contract = entry.roles?.[role];
        if (contract) return { name: role, namespace: space, ...contract };
    }
    return null;
}

/**
 * The tools of every namespace, with the namespace they came from.
 *
 * The first namespace wins: a tool that two systems bring is one tool, and the second one
 * is left alone — a tool that means two things at once is a tool nobody can call.
 *
 * @param {object} spec
 * @returns {Array<{ name: string, namespace: string, description: string,
 *   parameters: object|null, write: boolean }>}
 * @exports
 * @ai.hint pure
 */
export function toolsOfNamespaces(spec) {
    const out = [];
    const seen = new Set();
    for (const [space, entry] of Object.entries(specNamespaces(spec))) {
        for (const [name, tool] of Object.entries(entry.tools)) {
            if (seen.has(name)) continue;
            seen.add(name);
            out.push({
                name,
                namespace: space,
                description: tool.description,
                parameters: tool.parameters,
                write: tool.write,
            });
        }
    }
    return out;
}

/**
 * The roles of every namespace, with the namespace they came from.
 *
 * @param {object} spec
 * @returns {Array<{ name: string, namespace: string, instructions: string,
 *   schema: object|null, schemaName: string }>}
 * @exports
 * @ai.hint pure
 */
export function rolesOfNamespaces(spec) {
    const out = [];
    const seen = new Set();
    for (const [space, entry] of Object.entries(specNamespaces(spec))) {
        for (const [name, role] of Object.entries(entry.roles)) {
            if (seen.has(name)) continue;
            seen.add(name);
            out.push({ name, namespace: space, ...role });
        }
    }
    return out;
}

/**
 * The facilities of every namespace.
 *
 * @param {object} spec
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function facilitiesOfNamespaces(spec) {
    const out = [];
    for (const entry of Object.values(specNamespaces(spec))) {
        for (const name of entry.facilities) {
            if (!out.includes(name)) out.push(name);
        }
    }
    return out;
}

/**
 * The data of every namespace.
 *
 * @param {object} spec
 * @returns {Array<{ namespace: string, key: string, text: string }>}
 * @exports
 * @ai.hint pure
 */
export function dataOfNamespaces(spec) {
    const out = [];
    for (const [space, entry] of Object.entries(specNamespaces(spec))) {
        for (const [key, text] of Object.entries(entry.data)) {
            out.push({ namespace: space, key, text });
        }
    }
    return out;
}

/**
 * The tools that write: the ones the namespaces marked as such.
 *
 * A tool that no namespace knows is **not** in this list: the gate lets it through (it acts),
 * but the interception of the write does not catch it — the parent decides that.
 *
 * @param {object} spec
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function writeToolsOfNamespaces(spec) {
    return toolsOfNamespaces(spec)
        .filter((tool) => tool.write)
        .map((tool) => tool.name);
}

/**
 * The registry of the tools of a spec: which of them only read and which of them write.
 *
 * The registry of the house (`READ_ONLY_TOOLS` and `WRITE_TOOLS` of the gate) is the base,
 * and the namespaces **add** to it: a tool that a namespace marks as writing writes, and a
 * tool that a namespace marks as reading reads.
 *
 * The declaration of a namespace is trusted: the tools of a system are its own, and the
 * house learns them from the system. A tool that no namespace names keeps the behaviour of
 * the base — it acts (the gate opens for it), but it does not write by itself.
 *
 * @param {object} spec
 * @returns {{ readOnly: Set<string>, write: Set<string> }}
 * @exports
 * @ai.hint pure
 */
export function toolRegistry(spec) {
    const readOnly = new Set();
    const write = new Set();
    for (const tool of toolsOfNamespaces(spec)) {
        if (tool.write) write.add(tool.name);
        else readOnly.add(tool.name);
    }
    return { readOnly, write };
}
