/**
 * @file test/code-cache.test.js
 * @module test/code-cache
 * @purpose Tests of the cache of the programs of Code Mode.
 * @depends node:test, node:assert, shared/code-cache
 * @ai.tags test, code-mode, cache
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodeCache, codeCacheKey, codeCacheStats, CODE_CACHE_LIMITS } from '../src/shared/code-cache.js';

test('the key of a program is the same for the same text and differs for another', () => {
    const a = codeCacheKey('return 1;', ['read_file', 'write_file']);
    const b = codeCacheKey('return 1;', ['write_file', 'read_file']);
    const c = codeCacheKey('return 2;', ['read_file', 'write_file']);
    // The order of the tools does not matter: the set is the same set.
    assert.equal(a, b);
    assert.notEqual(a, c);
});

test('the key holds the set of the tools and the version of the contract', () => {
    const one = codeCacheKey('return 1;', ['read_file']);
    const two = codeCacheKey('return 1;', ['read_file', 'write_file']);
    assert.notEqual(one, two);
    // The version of the contract is part of the key: a program of an older contract is
    // another program.
    assert.notEqual(codeCacheKey('return 1;', ['read_file'], 1), codeCacheKey('return 1;', ['read_file'], 2));
});

test('the cache keeps the text of a program and gives it back', () => {
    const cache = createCodeCache();
    const key = codeCacheKey('return 42;');
    assert.equal(cache.get(key), null);
    assert.equal(cache.put(key, 'return 42;'), true);
    assert.equal(cache.get(key), 'return 42;');
    assert.equal(cache.size(), 1);
    assert.ok(cache.bytes() > 0);
});

test('a program that is too big is not kept', () => {
    const cache = createCodeCache({ maxProgramBytes: 32 });
    const key = codeCacheKey('x'.repeat(100));
    assert.equal(cache.put(key, 'x'.repeat(100)), false);
    assert.equal(cache.size(), 0);
});

test('an empty program is not kept', () => {
    const cache = createCodeCache();
    assert.equal(cache.put(codeCacheKey('  '), '  '), false);
    assert.equal(cache.size(), 0);
});

test('the entry expires by time', () => {
    let moment = 1_000;
    const cache = createCodeCache({ ttlMs: 100, now: () => moment });
    const key = codeCacheKey('return 1;');
    cache.put(key, 'return 1;');
    assert.equal(cache.get(key), 'return 1;');
    // The time moved past the TTL: the entry is gone.
    moment += 200;
    assert.equal(cache.get(key), null);
    assert.equal(cache.size(), 0);
});

test('the oldest entry is dropped when the cache is full', () => {
    const cache = createCodeCache({ maxEntries: 2 });
    const first = codeCacheKey('return 1;');
    const second = codeCacheKey('return 2;');
    const third = codeCacheKey('return 3;');
    cache.put(first, 'return 1;');
    cache.put(second, 'return 2;');
    cache.put(third, 'return 3;');
    assert.equal(cache.size(), 2);
    // The oldest one is gone, the newest two are here.
    assert.equal(cache.has(first), false);
    assert.equal(cache.has(second), true);
    assert.equal(cache.has(third), true);
});

test('the cache is bounded by the sum of its bytes', () => {
    const cache = createCodeCache({ maxBytes: 64, maxEntries: 100 });
    cache.put(codeCacheKey('a'.repeat(40)), 'a'.repeat(40));
    cache.put(codeCacheKey('b'.repeat(40)), 'b'.repeat(40));
    assert.ok(cache.bytes() <= 64, `the cache holds ${cache.bytes()} bytes, the cap is 64`);
});

test('the report of the cache tells how often it helped', () => {
    const cache = createCodeCache();
    const key = codeCacheKey('return 1;');
    cache.get(key);
    cache.put(key, 'return 1;');
    cache.get(key);
    const stats = codeCacheStats(cache);
    assert.equal(stats.entries, 1);
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 1);
    assert.equal(stats.ttlMs, CODE_CACHE_LIMITS.ttlMs);
});

test('a cache that is not there answers with empty numbers', () => {
    const stats = codeCacheStats(null);
    assert.equal(stats.entries, 0);
    assert.equal(stats.bytes, 0);
});

test('one program may be forgotten and the whole cache may be emptied', () => {
    const cache = createCodeCache();
    const key = codeCacheKey('return 1;');
    cache.put(key, 'return 1;');
    assert.equal(cache.remove(key), true);
    assert.equal(cache.remove(key), false);
    cache.put(key, 'return 1;');
    cache.clear();
    assert.equal(cache.size(), 0);
    assert.equal(cache.bytes(), 0);
});
