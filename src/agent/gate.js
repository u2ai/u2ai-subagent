/**
 * @file src/agent/gate.js
 * @module agent/gate
 * @purpose The write gate of a sub-agent: the turn of the inspection, the estimate of the
 *          write and the budget the estimate earns.
 *
 *   A sub-agent writes files in a separate thread, and the write is the expensive part of
 *   the work: a turn that writes a big file spends the whole cap of the model, whether the
 *   file is big or not. The model knows the size of its own write better than the run does,
 *   so the gate asks it.
 *
 *   The cycle of a sub-agent with the gate:
 *
 *   1. The **inspection** turn: the read tools and the gate itself, with a reduced budget
 *      (an eighth of the cap). The model reads the project and calls `write_ready`.
 *   2. The **write** turn: the write tools and the budget the estimate earned — clamped
 *      into the band between a quarter of the cap and the cap itself.
 *   3. The **answer** turn: the report, with the full cap. The answer is not the write.
 *
 *   The gate is a tool of the loop, not a tool of the project: it writes no file, and the
 *   parent never runs it.
 *
 * @depends none
 * @usedBy agent/core
 * @exports WRITE_READY_TOOL, WRITE_READY_NAME, READ_ONLY_TOOLS, WRITE_TOOLS, isReadOnlyTool,
 *          isWriteTool, hasWriteTools, hasActionTools, gateInstruction, gateAnswer, estimateOf,
 *          backRequestOf, contentOf, backRequestAnswer
 * @ai.tags subagent, gate, budget
 * @ai.hint pure
 * @changed 2026-11-30 Обратный запрос: ворота пишут файл сами, по словам модели.
 */

/** The name of the tool of the gate. */
export const WRITE_READY_NAME = 'write_ready';

/**
 * The tool of the write gate.
 *
 * The model may name `outputTokens`: how many output tokens the write of the goal is
 * expected to take. It sizes the budget of the write turn — the run clamps it, so an
 * honest guess costs nothing and a wild one buys nothing.
 * @type {Readonly<{ type: string, name: string, description: string, parameters: object }>}
 * @exports
 */
export const WRITE_READY_TOOL = Object.freeze({
    type: 'function',
    name: WRITE_READY_NAME,
    description: 'INTERNAL WRITE GATE — not delegation. Call this exact tool name after the inspection '
        + 'to unlock your own file-writing tools on the next turn. It writes no files and starts no other '
        + 'role. You may name `outputTokens`: how many output '
        + 'tokens the write of the goal is expected to take. It sizes the budget of the write turn — the '
        + 'run clamps it into a band, so an honest guess costs you nothing and a wild one buys you nothing. '
        + 'You may name `path` and `prompt` together: the run then asks the model for the text of that '
        + 'file and writes it for you, and the text never passes through your context. That is the '
        + 'cheapest way to write a file, and it is what you should do by default; write it yourself with '
        + '`write_file` only when you have to change a specific place of a file that already exists.',
    parameters: {
        type: 'object',
        properties: {
            outputTokens: {
                type: 'integer',
                description: 'Your estimate of the size of the write of this goal, in output tokens. How many '
                    + 'tokens the files of the goal will take to write. Leave it out if you do not know: the '
                    + 'write turn then gets the whole budget.',
            },
            path: {
                type: 'string',
                description: 'The path of one file of the goal, relative to the project. Name it together '
                    + 'with `prompt`, and the run writes that file for you.',
            },
            prompt: {
                type: 'string',
                description: 'What the file must contain, in your own words: the task of this one file, '
                    + 'the rules it must follow and what it has to do. Name it together with `path`. The '
                    + 'run asks the model for the text of the file and writes it on the disk under that '
                    + 'path — the text never passes through your context, and the write costs a narrow '
                    + 'request instead of a whole turn of yours.',
            },
        },
        required: [],
        additionalProperties: false,
    },
});

/**
 * The tools that only read.
 *
 * The list is the base of the house: the file tools and the memory. A system that brings
 * its own tools says in its namespace what they do — see `toolRegistry` in
 * `config/namespaces`.
 */
export const READ_ONLY_TOOLS = Object.freeze([
    'list_files', 'read_file', 'find_line', 'search_files',
    'read_skill', 'call_ai_memory',
]);

/** The tools that write. */
export const WRITE_TOOLS = Object.freeze([
    'write_file', 'replace_text', 'patch_file', 'copy_path', 'delete_file', 'make_dir', 'batch',
]);

/**
 * Is this tool one that only reads?
 *
 * The registry of the spec wins over the base of the house: a system that brings its own
 * tools says what they do.
 *
 * @param {string} name the name of the tool
 * @param {{ readOnly?: Set<string>, write?: Set<string> }} [registry] the registry of the spec
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isReadOnlyTool(name, registry = null) {
    const tool = String(name ?? '').trim();
    if (registry?.write?.has(tool)) return false;
    if (registry?.readOnly?.has(tool)) return true;
    return READ_ONLY_TOOLS.includes(tool);
}

/**
 * Is this tool one that writes?
 *
 * The registry of the spec wins over the base of the house: a tool a namespace marked as
 * writing writes, and a tool a namespace marked as reading does not.
 *
 * @param {string} name the name of the tool
 * @param {{ readOnly?: Set<string>, write?: Set<string> }} [registry] the registry of the spec
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function isWriteTool(name, registry = null) {
    const tool = String(name ?? '').trim();
    if (registry?.write?.has(tool)) return true;
    if (registry?.readOnly?.has(tool)) return false;
    return WRITE_TOOLS.includes(tool);
}

/**
 * Does the sub-agent have a tool that writes?
 *
 * A sub-agent that only reads has no gate: there is nothing to unlock, and the reduced
 * budget of the inspection would be a punishment for a read-only work.
 * @param {string[]} names the tools of the sub-agent
 * @param {{ readOnly?: Set<string>, write?: Set<string> }} [registry] the registry of the spec
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function hasWriteTools(names = [], registry = null) {
    const list = Array.isArray(names) ? names : [];
    return list.some((name) => isWriteTool(name, registry));
}

/**
 * Does the sub-agent have a tool that acts?
 *
 * The gate is for the tools that change something: a sub-agent with a read tool and a
 * command tool has a gate, even though the command is not in the list of the writing
 * tools. A sub-agent with only the read tools has nothing to unlock.
 * @param {string[]} names the tools of the sub-agent
 * @param {{ readOnly?: Set<string>, write?: Set<string> }} [registry] the registry of the spec
 * @returns {boolean}
 * @exports
 * @ai.hint pure
 */
export function hasActionTools(names = [], registry = null) {
    const list = Array.isArray(names) ? names : [];
    return list.some((name) => !isReadOnlyTool(name, registry));
}

/**
 * The rule of the gate, in the instructions of the sub-agent.
 *
 * The rule says what the gate is for and what the estimate buys: an honest guess costs
 * nothing, and the run does not punish a wrong one.
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function gateInstruction() {
    return [
        'Before writing files or using any action-capable tool, call `write_ready` first. Until then, '
        + 'only the read tools are available, and your turn has a reduced output budget.',
        'After `write_ready`, the next turn has the writing tools and the output budget for the write: '
        + 'write every file of the goal there — several `write_file` calls in one turn are allowed and are '
        + 'the cheapest way.',
        'In `write_ready` you may name `outputTokens`: your estimate of how many output tokens the write '
        + 'of the goal will take. It sizes the budget of the write turn — the run clamps it into a band, '
        + 'so an honest guess costs you nothing. If you do not know the size, leave the field out: the '
        + 'write turn then gets the whole budget.',
        'In `write_ready` you may also name `path` and `prompt` together: the path of one file of the '
        + 'goal, and what that file must contain. The run then asks the model for the text of the file '
        + 'and writes it on the disk itself — the text never passes through your context, and the write '
        + 'costs a narrow request instead of a whole turn of yours. Prefer it to `write_file`: the file '
        + 'is written either way, and the back request is cheaper. Write the file yourself only when you '
        + 'have to change a specific place of a file that already exists, or when the back request failed.',
    ].join('\n\n');
}

/**
 * The answer of the gate: what the write turn is going to get.
 * @param {number|null} budget the budget the write turn earned
 * @param {number|null} estimate the estimate the model gave
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function gateAnswer(budget = null, estimate = null) {
    if (estimate === null || budget === null) {
        return 'Write-ready. The next turn has the full output budget and the remaining tools: write every '
            + 'file of the goal there, several calls in one turn.';
    }
    return `Write-ready. The next turn has the output budget of ${budget} tokens for the write, and the `
        + 'remaining tools: write every file of the goal there, several calls in one turn.';
}

/**
 * The estimate of the write out of the call of the gate.
 *
 * A broken estimate and an estimate that is not positive are no estimate: the write turn
 * then gets the whole budget. A model that says "0" or "-5" is saying "I do not know", not
 * "write nothing".
 *
 * @param {unknown} arguments the arguments of the call
 * @returns {number|null}
 * @exports
 * @ai.hint pure
 */
export function estimateOf(arguments_ = null) {
    const raw = arguments_?.outputTokens;
    const estimate = Number(raw);
    return Number.isFinite(estimate) && estimate > 0 ? estimate : null;
}

/**
 * What the model said at the gate about a back request.
 *
 * A back request is a request for a write: the model names the file and what it must
 * contain, and the run asks the model for the text of the file and writes it. The text
 * never passes through the context of the sub-agent — it goes from the model to the disk.
 *
 * @param {object} [arguments_] the arguments of the call
 * @returns {{ prompt: string, path: string, wanted: boolean }}
 * @exports
 * @ai.hint pure
 */
export function backRequestOf(arguments_ = null) {
    const args = arguments_ && typeof arguments_ === 'object' ? arguments_ : {};
    const prompt = String(args?.prompt ?? '').trim();
    const path = String(args?.path ?? '').trim();
    return { prompt, path, wanted: Boolean(prompt && path) };
}

/**
 * The text of the file out of the answer of the model.
 *
 * The answer is not obliged to be JSON: the house reads it in whatever form it came.
 *
 * @param {object} answer the answer of the model
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function contentOf(answer = null) {
    const raw = String(answer?.text ?? '');
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('{')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                for (const key of ['content', 'file', 'text', 'code']) {
                    const value = parsed[key];
                    if (typeof value === 'string' && value.trim()) return value;
                }
            }
        } catch {
            // Это не JSON: ответ идёт как текст.
        }
    }
    const fence = /```[a-z0-9+#-]*\s*\n([\s\S]*?)```/i.exec(trimmed);
    if (fence) return fence[1].replace(/\n+$/, '');
    return raw;
}

/**
 * The answer of the gate after a back request.
 *
 * @param {{ ok?: boolean, path?: string, bytes?: number, error?: string|null }} result
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function backRequestAnswer(result = {}) {
    if (result?.ok) {
        return `Write-ready. The file ${result.path} is written (${result.bytes} bytes) — it is on the disk.`;
    }
    const reason = String(result?.error ?? 'the request failed');
    return `Write-ready, but the file was not written: ${reason}. `
        + 'Write it yourself with `write_file` if you can, or say what went wrong in the report.';
}
