/**
 * @file test/code-mode-cache.test.js
 * @module test/code-mode-cache
 * @purpose Tests of the cache of the programs of Code Mode.
 * @depends node:test, node:assert, agent/code-mode, shared/code-cache
 * @ai.tags test, code-mode, cache
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCodeModeRunner, codeModeCacheKey, codeModeCacheStats } from '../src/agent/code-mode.js';
import { createCodeCache, codeCacheKey } from '../src/shared/code-cache.js';

test('the key of a program holds the note, the code and the tools', () => {
    const tools = [{ name: 'read_file' }];
    // The note is part of the program: программа с другой целью есть другая программа.
    assert.notEqual(
        codeModeCacheKey('return 1;', tools, 'the purpose A'),
        codeModeCacheKey('return 1;', tools, 'the purpose B'),
    );
    assert.notEqual(
        codeModeCacheKey('return 1;', tools, 'the purpose A'),
        codeModeCacheKey('return 2;', tools, 'the purpose A'),
    );
    assert.notEqual(
        codeModeCacheKey('return 1;', [{ name: 'read_file' }], 'n'),
        codeModeCacheKey('return 1;', [{ name: 'write_file' }], 'n'),
    );
    // The same program with the same note and the same tools is the same key.
    assert.equal(
        codeModeCacheKey('return 1;', tools, 'the purpose A'),
        codeModeCacheKey('return 1;', tools, 'the purpose A'),
    );
});

test('the key of the house is the key of the module', () => {
    // The key of дома — тот же ключ, что и у модуля: одна правда о том, что есть
    // программа. Дом кладёт в ключ заметку и текст программы.
    assert.equal(
        codeModeCacheKey('return 1;', [{ name: 'read_file' }], ''),
        codeCacheKey('\nreturn 1;', ['read_file']),
    );
});

test('the house keeps the program and does not build it again', async () => {
    const cache = createCodeCache();
    let built = 0;
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        cache,
    });

    // The program has a note: the purpose rides at its head.
    const args = { code: 'return { ok: true };', purpose: 'the dialog that pairs a device' };

    const first = await runner(args);
    assert.match(first, /The program ran/);
    // The first time the house built the program, and it says nothing about the cache.
    assert.doesNotMatch(first, /knew this program already/);

    const second = await runner(args);
    assert.match(second, /The program ran/);
    // The second time the house **knew** the program: it did not build it again.
    assert.match(second, /knew this program already/);

    // The cache holds the program, and the note is in it.
    const stats = cache.stats();
    assert.equal(stats.entries, 1);
    assert.ok(stats.hits >= 1);
    const key = codeModeCacheKey(args.code, [{ name: 'read_file' }], 'The purpose of this program: the dialog that pairs a device.');
    const kept = cache.getValue(key);
    assert.ok(String(kept).includes('the dialog that pairs a device'));
    assert.ok(String(kept).includes('return { ok: true };'));
    assert.equal(built, 0);
});

test('a program with another purpose is another program', async () => {
    const cache = createCodeCache();
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        cache,
    });
    const code = 'return { ok: true };';
    await runner({ code, purpose: 'the purpose A' });
    const other = await runner({ code, purpose: 'the purpose B' });
    // The note is другой, значит и программа другая: дом собрал её заново.
    assert.doesNotMatch(other, /knew this program already/);
    assert.equal(cache.stats().entries, 2);
});

test('the report of the cache of the house answers', () => {
    const stats = codeModeCacheStats();
    assert.equal(typeof stats.entries, 'number');
    assert.equal(typeof stats.bytes, 'number');
});
