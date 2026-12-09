/**
 * @file test/back-request.test.js
 * @module test/back-request
 * @purpose The tests of the back request of a sub-agent: the gate writes the file.
 *
 * @depends node:test, agent/core, agent/gate, agent/back-request
 * @ai.tags test, subagent, back-request
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';

import { runSubAgent } from '../src/agent/core.js';
import { backRequestOf, contentOf } from '../src/agent/gate.js';
import { parseModelAnswer } from '../src/openai/parser.js';

test('the back request of the gate names the file and the task', () => {
    const wanted = backRequestOf({ path: 'src/main.js', prompt: 'The entry of the project.' });
    assert.equal(wanted.wanted, true);
    assert.equal(wanted.path, 'src/main.js');
    assert.equal(wanted.prompt, 'The entry of the project.');

    // Без промпта или без пути — это не просьба, а обычные ворота.
    assert.equal(backRequestOf({ path: 'src/main.js' }).wanted, false);
    assert.equal(backRequestOf({ prompt: 'The entry.' }).wanted, false);
    assert.equal(backRequestOf(null).wanted, false);
});

test('the text of the file is taken from the answer, whatever the form of it', () => {
    assert.equal(contentOf({ text: 'const a = 1;' }), 'const a = 1;');
    assert.equal(contentOf({ text: '{"content": "const a = 1;"}' }), 'const a = 1;');
    assert.equal(contentOf({ text: '```js\nconst a = 1;\n```' }), 'const a = 1;');
    assert.equal(contentOf({ text: '   ' }), '');
    assert.equal(contentOf(null), '');
});

test('the gate of a sub-agent writes the file the model asked for', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ai-subagent-back-'));
    try {
        let turn = 0;
        const client = {
            config: { model: 'test-model', effort: 'low' },
            async request() {
                turn += 1;
                // Первый ход: ворота с обратным запросом.
                if (turn === 1) {
                    return parseModelAnswer({
                        status: 'completed',
                        output: [{
                            type: 'function_call',
                            id: 'fc-1',
                            call_id: 'c-1',
                            name: 'write_ready',
                            arguments: JSON.stringify({
                                path: 'note.txt',
                                prompt: 'The note of the project.',
                            }),
                        }],
                    });
                }
                // Второй ход: узкий запрос — модель пишет только этот файл.
                if (turn === 2) {
                    return parseModelAnswer({
                        status: 'completed',
                        output: [{
                            type: 'message',
                            content: [{ type: 'output_text', text: 'the text of the file\n' }],
                        }],
                    });
                }
                // Третий ход: ответ суб-агента.
                return parseModelAnswer({ status: 'completed', output_text: 'The note is written.' });
            },
        };
        const report = await runSubAgent({
            spec: {
                role: { name: 'coder', tools: ['read_file', 'write_file'] },
                goal: 'Write the note.',
                files: ['note.txt'],
                rights: { cwd: root },
            },
            client,
            onCall: async (call) => {
                // **Чтение для патча.** Файла ещё нет — ответ пустой, и обратный запрос
                // пишет файл целиком.
                if (call.name === 'read_for_patch') {
                    return '';
                }
                if (call.name === 'write_file') {
                    const { writeFile } = await import('node:fs/promises');
                    await writeFile(path.join(root, call.arguments.path), call.arguments.content, 'utf8');
                    return `Written ${call.arguments.path}.`;
                }
                return 'ok';
            },
        });

        // Файл на диске — и это тот самый текст, что вернула модель.
        assert.equal(await readFile(path.join(root, 'note.txt'), 'utf8'), 'the text of the file\n');
        assert.equal(report.ok, true);
        // Отчёт говорит, что файл записан.
        assert.match(report.report, /note\.txt|written/i);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('the back request of an existing file is a patch: the house sends the place and applies the answer', async () => {
    // **Настоящий патч.** Файл есть — дом шлёт модели место, модель отвечает
    // изменёнными строками, дом вклеивает их на место.
    const root = await mkdtemp(path.join(os.tmpdir(), 'ai-subagent-back-patch-'));
    try {
        await writeFile(path.join(root, 'note.txt'), 'the first line\nthe second line\nthe third line\n', 'utf8');
        let turn = 0;
        let asked = null;
        const client = {
            config: { model: 'test-model', effort: 'low' },
            async request(body) {
                turn += 1;
                if (turn === 1) {
                    return parseModelAnswer({
                        status: 'completed',
                        output: [{
                            type: 'function_call',
                            id: 'fc-1',
                            call_id: 'c-1',
                            name: 'write_ready',
                            arguments: JSON.stringify({
                                path: 'note.txt',
                                prompt: 'The note of the project.',
                            }),
                        }],
                    });
                }
                if (turn === 2) {
                    // Узкий запрос: модель отвечает куском — и говорит, какие строки
                    // меняет.
                    asked = body;
                    return parseModelAnswer({
                        status: 'completed',
                        output: [{
                            type: 'message',
                            content: [{ type: 'output_text', text: '@@ 2-2 @@\nthe second line, changed\n' }],
                        }],
                    });
                }
                return parseModelAnswer({ status: 'completed', output_text: 'The note is changed.' });
            },
        };
        const report = await runSubAgent({
            spec: {
                role: { name: 'coder', tools: ['read_file', 'write_file'] },
                goal: 'Change the note.',
                files: ['note.txt'],
                rights: { cwd: root },
            },
            client,
            onCall: async (call) => {
                if (call.name === 'read_for_patch') {
                    // Родитель читает файл — сырым текстом.
                    return await readFile(path.join(root, call.arguments.path), 'utf8');
                }
                if (call.name === 'write_file') {
                    await writeFile(path.join(root, call.arguments.path), call.arguments.content, 'utf8');
                    return `Written ${call.arguments.path}.`;
                }
                return 'ok';
            },
        });

        // Файл на диске — и изменена **только** вторая строка.
        assert.equal(
            await readFile(path.join(root, 'note.txt'), 'utf8'),
            'the first line\nthe second line, changed\nthe third line\n',
        );
        assert.equal(report.ok, true);
        // Узкий запрос нёс место файла с номерами строк — и просит кусок, а не файл.
        const input = JSON.stringify(asked?.input ?? []);
        assert.match(input, /2\| the second line/);
        assert.match(String(asked?.instructions ?? ''), /@@ 12-18 @@/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('a back request that fails does not lie: the file is not written', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'ai-subagent-back-fail-'));
    try {
        let turn = 0;
        let wrote = false;
        const client = {
            config: { model: 'test-model', effort: 'low' },
            async request() {
                turn += 1;
                if (turn === 1) {
                    return parseModelAnswer({
                        status: 'completed',
                        output: [{
                            type: 'function_call',
                            id: 'fc-1',
                            call_id: 'c-1',
                            name: 'write_ready',
                            arguments: JSON.stringify({
                                path: 'note.txt',
                                prompt: 'The note of the project.',
                            }),
                        }],
                    });
                }
                // Узкий запрос: модель ответила пустотой.
                if (turn === 2) {
                    return parseModelAnswer({ status: 'completed', output_text: '   ' });
                }
                return parseModelAnswer({ status: 'completed', output_text: 'The note is not written.' });
            },
        };
        const report = await runSubAgent({
            spec: {
                role: { name: 'coder', tools: ['read_file', 'write_file'] },
                goal: 'Write the note.',
                files: ['note.txt'],
                rights: { cwd: root },
            },
            client,
            onCall: async (call) => {
                if (call.name === 'write_file') wrote = true;
                return 'ok';
            },
        });

        // Файла нет, и никто не сказал, что он есть.
        assert.equal(wrote, false);
        assert.equal(report.ok, true);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
