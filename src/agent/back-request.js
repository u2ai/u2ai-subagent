/**
 * @file src/agent/back-request.js
 * @module agent/back-request
 * @purpose The back request of a sub-agent: the gate asks the model for a file and writes it.
 *
 *   A sub-agent writes files in a separate thread, and the write is the expensive part of
 *   the work: the write turn carries the whole history of the reading with it. The back
 *   request is a narrow request about one file — the model is asked for the text of the
 *   file, and the answer goes straight to the disk, without passing through the context
 *   of the sub-agent.
 *
 *   The answer is not obliged to be JSON: the house reads it in whatever form it came.
 *
 * @depends openai/parser
 * @usedBy agent/core
 * @exports runBackRequest, BACK_REQUEST_LIMIT
 * @ai.tags subagent, gate, budget, tokens
 * @ai.hint io
 * @changed 2026-11-30 Обратный запрос: ворота пишут файл сами, по словам модели.
 */

/**
 * How many back requests a sub-agent may make.
 *
 * A sub-agent that makes them without end pays twice for one and the same file.
 */
export const BACK_REQUEST_LIMIT = 3;

/**
 * The instructions of the narrow request: write one file and answer with its text.
 *
 * @param {{ path?: string, goal?: string, files?: string[] }} request
 * @returns {string}
 * @ai.hint pure
 */
function instructionsOf({ path = '', goal = '', files = [] } = {}) {
    const lines = [
        'You write one file of a project and answer with its whole text.',
        '',
        '- The answer **is** the text of the file: no preamble, no explanation, no markdown',
        '  fence around it, no note about what you did. The host writes the answer on the disk',
        '  under the exact path it gave you.',
        '- The file is finished: no placeholder, no "the rest is left as an exercise", no empty',
        '  function that only repeats its comment.',
        '- Keep the style of the project: its naming, its formatting, its module format, its',
        '  comments.',
    ];
    if (path) lines.push('', `- The file is \`${path}\`.`);
    const owned = (Array.isArray(files) ? files : []).map((item) => String(item ?? '').trim()).filter(Boolean);
    if (owned.length) lines.push(`- The work owns: ${owned.join(', ')}.`);
    if (goal) lines.push('', '## The goal of the work', goal);
    return lines.join('\n');
}

/**
 * The task of the narrow request: what the file must contain.
 *
 * @param {{ path?: string, prompt?: string }} request
 * @returns {string}
 * @ai.hint pure
 */
function inputOf({ path = '', prompt = '' } = {}) {
    return ['## The file', `- path: ${path}`, '', '## What the file must contain', prompt].join('\n');
}

/**
 * The back request: the model writes the file, and the parent puts it on the disk.
 *
 * @param {{ client: object, model?: string|null, effort?: string|null, path?: string,
 *   prompt?: string, goal?: string, files?: string[], budget?: number|null,
 *   signal?: AbortSignal|null, write?: Function|null }} request
 *   `write` puts the file on the disk: `async (rel, content) => text`.
 * @returns {Promise<{ ok: boolean, path: string, content: string, bytes: number,
 *   answer: string, error: string|null }>}
 * @exports
 * @ai.hint io
 */
export async function runBackRequest({
    client = null,
    model = null,
    effort = null,
    path = '',
    prompt = '',
    goal = '',
    files = [],
    budget = null,
    signal = null,
    write = null,
} = {}) {
    const rel = String(path ?? '').trim();
    const ask = String(prompt ?? '').trim();
    if (!rel || !ask) {
        return { ok: false, path: rel, content: '', bytes: 0, answer: '', error: 'The request names no file or no task.' };
    }
    if (!client?.request) {
        return { ok: false, path: rel, content: '', bytes: 0, answer: '', error: 'This run has no client for the model.' };
    }
    let answer;
    try {
        answer = await client.request({
            model: model ?? client?.config?.model ?? null,
            instructions: instructionsOf({ path: rel, goal, files }),
            input: [{ role: 'user', content: [{ type: 'input_text', text: inputOf({ path: rel, prompt: ask }) }] }],
            tools: [],
            maxOutputTokens: Number.isSafeInteger(budget) && budget > 0 ? budget : null,
        }, { signal });
    } catch (error) {
        const message = String(error?.message ?? error ?? 'The host did not answer.');
        return { ok: false, path: rel, content: '', bytes: 0, answer: '', error: message };
    }
    const content = contentOf(answer);
    if (!content.trim()) {
        return {
            ok: false,
            path: rel,
            content: '',
            bytes: 0,
            answer: '',
            error: answer?.refusal
                ? `The model refused: ${answer.refusal}`
                : 'The model answered with no text of the file.',
        };
    }
    let note = '';
    if (typeof write === 'function') {
        try {
            note = String(await write(rel, content) ?? '');
        } catch (error) {
            return {
                ok: false,
                path: rel,
                content,
                bytes: Buffer.byteLength(content, 'utf8'),
                answer: '',
                error: String(error?.message ?? error ?? 'The file could not be written.'),
            };
        }
    }
    return {
        ok: true,
        path: rel,
        content,
        bytes: Buffer.byteLength(content, 'utf8'),
        answer: note,
        error: null,
    };
}

/**
 * The text of the file out of the answer of the model.
 *
 * @param {object} answer the answer of the model
 * @returns {string}
 * @ai.hint pure
 */
function contentOf(answer = null) {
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
