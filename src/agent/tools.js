/**
 * @file src/agent/tools.js
 * @module agent/tools
 * @purpose The tools of a sub-agent: the same tools the parent has, minus what it may not.
 *
 *   A sub-agent does not invent its tools: the parent names them in the spec, and the
 *   sub-agent calls exactly those. The executor is the same one the parent uses — the
 *   sub-agent inherits the tools, the rights and the skills of the process that started
 *   it, so the files it writes are written the same way and by the same rules.
 *
 *   The tools of the sub-agent work in the working directory of the parent, and the files
 *   it may write are the files of its goal: a file that belongs to another step of the
 *   parent is not its file.
 *
 * @depends config/namespaces
 * @usedBy agent/core, client/interface
 * @exports SUBAGENT_TOOLS, toolSpecsOf, toolSpecOf, toolAllowed, filterTools, toolNames
 * @ai.tags subagent, tools
 * @ai.hint pure
 */

import { toolsOfNamespaces } from '../config/namespaces.js';

/**
 * The tools a sub-agent knows about.
 *
 * The list is the shape of the surface, not the source of the truth: the parent decides
 * which of them the sub-agent may call, and the parent's executor runs them.
 */
export const SUBAGENT_TOOLS = Object.freeze([
    'list_files', 'read_file', 'find_line', 'search_files',
    'write_file', 'replace_text', 'patch_file', 'batch', 'delete_file', 'make_dir', 'copy_path',
    'read_skill', 'call_ai_memory',
    // Code Mode: the model writes a program, and the program runs in a sandbox of its own.
    'code_mode',
]);

/**
 * The specifications of the tools of a spec: what the model is told about each of them.
 *
 * The spec may carry the specifications in its **namespaces**: a system of the house hands
 * over the description and the schema of the arguments of its own tools, and the model sees
 * them instead of a blank spec. A tool that no namespace names keeps the blank spec of the
 * house — the parent is the one who knows it, and it is the one who runs it.
 *
 * @param {object} spec the spec of the sub-agent
 * @returns {Map<string, { description: string, parameters: object|null, write: boolean }>}
 * @exports
 * @ai.hint pure
 */
export function toolSpecsOf(spec) {
    const out = new Map();
    for (const tool of toolsOfNamespaces(spec)) {
        out.set(tool.name, {
            description: tool.description,
            parameters: tool.parameters,
            write: tool.write,
        });
    }
    return out;
}

/**
 * The specification of one tool of the spec: what the model is told about it.
 *
 * @param {object} spec the spec of the sub-agent
 * @param {string} name the name of the tool
 * @returns {{ type: string, name: string, description: string, parameters: object }}
 * @exports
 * @ai.hint pure
 */
export function toolSpecOf(spec, name) {
    const tool = String(name ?? '').trim();
    const known = toolSpecsOf(spec).get(tool);
    if (!known) {
        // A tool the house does not know: the model gets the blank spec of the house, and
        // the parent is the one who runs it.
        return {
            type: 'function',
            name: tool,
            description: `The tool ${tool} of the project.`,
            parameters: { type: 'object', properties: {}, additionalProperties: true },
        };
    }
    return {
        type: 'function',
        name: tool,
        description: known.description || `The tool ${tool} of the project.`,
        parameters: known.parameters || { type: 'object', properties: {}, additionalProperties: true },
    };
}

/**
 * May the sub-agent call this tool?
 * @param {string[]} allowed the tools of the spec
 * @param {string} name the name of the tool
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function toolAllowed(allowed = [], name) {
    const list = Array.isArray(allowed) ? allowed.map((item) => String(item ?? '').trim()) : [];
    const tool = String(name ?? '').trim();
    if (!tool) return false;
    if (!list.length) return false;
    return list.includes(tool);
}

/**
 * The tools of the spec that the sub-agent may call.
 * @param {string[]} allowed
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function filterTools(allowed = []) {
    const list = Array.isArray(allowed) ? allowed : [];
    const out = [];
    for (const item of list) {
        const name = String(item ?? '').trim();
        if (!name || out.includes(name)) continue;
        out.push(name);
    }
    return out;
}

/**
 * The names of the tools of the spec.
 * @param {string[]} allowed
 * @returns {string[]}
 * @exports
 * @ai.hint pure
 */
export function toolNames(allowed = []) {
    return filterTools(allowed);
}
