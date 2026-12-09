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

import { applyHunks, hunksOf, numberedLines } from '@u2ai/shared/fs-file-state';

/**
 * How many back requests a sub-agent may make.
 *
 * A sub-agent that makes them without end pays twice for one and the same file.
 */
export const BACK_REQUEST_LIMIT = 3;

/**
 * The instructions of the narrow request: write one file and answer with its text.
 *
 * @param {{ path?: string, goal?: string, files?: string[], patch?: boolean }} request
 * @returns {string}
 * @ai.hint pure
 */
function instructionsOf({ path = '', goal = '', files = [], patch = false } = {}) {
    if (patch) {
        // **Настоящий патч.** Файл есть — модель отвечает не всем файлом, а куском:
        // она говорит, какие строки заменяет, и даёт их новый текст. Дом вклеивает
        // кусок на место, и остальное файла остаётся как было.
        const lines = [
            'You change part of one file of a project and answer with the changed part.',
            '',
            '- The answer is the **new text of the lines you replace** — nothing else:',
            '  no preamble, no explanation, no markdown fence around it.',
            '- Begin the answer with the range of the lines you replace: `@@ 12-18 @@`, and',
            '  then the new text of those lines. Several ranges are allowed: one `@@` header',
            '  per range, the ranges in the order of the file.',
            '- The host applies the ranges to the file: the lines you did not name stay as',
            '  they are. Do not answer with the whole file — only with the changed lines.',
        ];
        if (path) lines.push('', `- The file is \`${path}\`.`);
        const owned = (Array.isArray(files) ? files : []).map((item) => String(item ?? '').trim()).filter(Boolean);
        if (owned.length) lines.push(`- The work owns: ${owned.join(', ')}.`);
        if (goal) lines.push('', '## The goal of the work', goal);
        return lines.join('\n');
    }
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
 * @param {{ path?: string, prompt?: string, current?: string }} request
 * @returns {string}
 * @ai.hint pure
 */
function inputOf({ path = '', prompt = '', current = '' } = {}) {
    const lines = ['## The file', `- path: ${path}`, '', '## What the file must contain', prompt];
    if (current) {
        lines.push('', '## The file as it is now');
        lines.push('', 'The lines of the file, with their numbers:');
        lines.push('', current);
    }
    return lines.join('\n');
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
    read = null,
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
    // **Что там.** Файл есть — и это настоящий патч: дом шлёт модели место, модель
    // отвечает изменёнными строками, дом вклеивает их на место.
    let current = '';
    if (typeof read === 'function') {
        try {
            current = String(await read(rel) ?? '');
        } catch {
            current = '';
        }
    }
    const patch = Boolean(current.trim());
    const total = current ? current.split(/\r?\n/).length : 0;
    let answer;
    try {
        answer = await client.request({
            model: model ?? client?.config?.model ?? null,
            instructions: instructionsOf({ path: rel, goal, files, patch }),
            input: [{
                role: 'user',
                content: [{
                    type: 'input_text',
                    text: inputOf({
                        path: rel,
                        prompt: ask,
                        current: patch ? numberedLines(current.split(/\r?\n/), 1) : '',
                    }),
                }],
            }],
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
    // **Куски ответа.** Модель говорит, какие строки меняет, и даёт их новый текст.
    // Ответ без заголовков — это замена всего файла.
    const hunks = patch ? hunksOf(content, { from: 1, to: total }) : null;
    const text = patch ? applyHunks(current, hunks) : content;
    let note = '';
    if (typeof write === 'function') {
        try {
            note = String(await write(rel, text, { mode: patch ? 'patch' : 'whole', hunks }) ?? '');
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
        content: text,
        bytes: Buffer.byteLength(text, 'utf8'),
        answer: note,
        error: null,
        mode: patch ? 'patch' : 'whole',
        hunks,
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
