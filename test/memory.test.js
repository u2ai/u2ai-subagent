/**
 * @file test/memory.test.js
 * @module test/memory
 * @purpose Tests of the memory of the work: the files it keeps and the answers it reuses.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';

import { openMemory, memoryDirectory, memoryFilePath, memoryAnswerName } from '../src/agent/memory.js';
import { normalizeSpec, specMemory } from '../src/config/spec.js';

async function tempDir() {
    return await mkdtemp(path.join(os.tmpdir(), 'ai-subagent-memory-'));
}

test('the memory of the work keeps the text of a file', async () => {
    const root = await tempDir();
    try {
        const memory = openMemory({ root });
        await memory.put('src/styles.scss', '$c: red;\n');
        // The memory of the процесса has it...
        assert.equal(await memory.get('src/styles.scss'), '$c: red;\n');
        assert.equal(await memory.has('src/styles.scss'), true);
        // ...and it is on the disk of the work too, so a continued work finds it.
        const stored = JSON.parse(await readFile(memoryFilePath(memory.dir, 'src/styles.scss'), 'utf8'));
        assert.equal(stored.rel, 'src/styles.scss');
        assert.equal(stored.content, '$c: red;\n');
        // The files of the memory are known by their path in the проект.
        assert.ok((await memory.files()).includes('src/styles.scss'));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('the memory of the work keeps the answer', async () => {
    const root = await tempDir();
    try {
        const memory = openMemory({ root });
        await memory.answer('Fix the spacing of the header.', { ok: true, files: ['src/main.scss'] });
        const found = await memory.answers('Fix the spacing of the header.');
        assert.equal(found.ok, true);
        assert.deepEqual(found.files, ['src/main.scss']);
        // The answer of another goal is another answer.
        assert.equal(await memory.answers('Another goal.'), null);
        assert.ok(memoryAnswerName('Fix the spacing of the header.').endsWith('.json'));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('a file of the memory survives the close of the work and is found again', async () => {
    const root = await tempDir();
    try {
        const first = openMemory({ root });
        await first.put('main.js', 'console.log(1);\n');
        // A new work of the same directory — the memory of the disk is what it finds.
        const second = openMemory({ root });
        assert.equal(await second.get('main.js'), 'console.log(1);\n');
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('the memory of the work does not keep a file that is too big', async () => {
    const root = await tempDir();
    try {
        const memory = openMemory({ root });
        const huge = 'x'.repeat(5 * 1024 * 1024);
        assert.equal(await memory.put('big.txt', huge), null);
        assert.equal(await memory.has('big.txt'), false);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('the spec names the memory of the work', () => {
    const spec = normalizeSpec({ goal: 'Do something.', memory: { dir: '/tmp/work-1' } });
    assert.equal(specMemory(spec).dir, '/tmp/work-1');
    assert.equal(specMemory(spec).enabled, true);
    // A spec without a memory has none: the work keeps its files only in the process.
    assert.equal(specMemory(normalizeSpec({ goal: 'Do something.' })).enabled, false);
});

test('the directory of the memory is under the directory of the work', () => {
    const dir = memoryDirectory('/tmp/project', 'run-1');
    assert.ok(dir.includes('run-1'));
    assert.ok(dir.endsWith('memory'));
    // A work without a directory keeps no memory on the disk.
    assert.equal(memoryDirectory('', 'run-1'), '');
});
