/**
 * @file test/shared-regions.test.js
 * @module test/shared-regions
 * @purpose The shared block of the house carries named regions: the spaces of the house bring
 *          their own texts, and the names travel with the spec.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    SHARED_REGIONS,
    createSharedBlock,
    readSharedBlock,
    sharedAvailable,
} from '../src/shared/shared.js';
import { normalizeSpec, specSharedTexts, specTexts } from '../src/config/spec.js';

test('the base of the house has two regions', () => {
    assert.deepEqual([...SHARED_REGIONS], ['instructions', 'notes']);
});

test('the texts of the base regions travel in the block', () => {
    const { buffer, regions } = createSharedBlock({ instructions: 'You draw.', notes: 'the notes' });
    assert.deepEqual(regions, ['instructions', 'notes']);
    const shared = readSharedBlock(buffer);
    assert.equal(shared.text('instructions'), 'You draw.');
    assert.equal(shared.text('notes'), 'the notes');
    // A region that is not there is empty, not an error.
    assert.equal(shared.text('nothing'), '');
});

test('the block may carry more regions than the base', () => {
    const { buffer, regions } = createSharedBlock(
        { instructions: 'You draw.', notes: 'the notes', purposeMap: 'the map of the purposes' },
        ['purposeMap'],
    );
    assert.deepEqual(regions, ['instructions', 'notes', 'purposeMap']);
    const shared = readSharedBlock(buffer, regions);
    assert.equal(shared.text('purposeMap'), 'the map of the purposes');
    assert.equal(shared.text('instructions'), 'You draw.');
});

test('the names of the regions travel with the spec', () => {
    const { buffer, regions } = createSharedBlock(
        { instructions: 'You draw.', notes: '', purposeMap: 'the map' },
        ['purposeMap'],
    );
    const spec = normalizeSpec({
        role: { name: 'artist' },
        goal: 'Draw.',
        shared: buffer,
        sharedRegions: regions,
    });
    const texts = specSharedTexts(spec);
    assert.equal(texts.purposeMap, 'the map');
    assert.equal(texts.instructions, 'You draw.');
    // The texts of the role are read as they always were.
    assert.equal(specTexts(spec).instructions, 'You draw.');
});

test('the spec without a buffer has no shared texts', () => {
    const spec = normalizeSpec({ role: { name: 'artist' }, goal: 'Draw.' });
    assert.deepEqual(specSharedTexts(spec), {});
});

test('the block that was made without the names still reads the base', () => {
    // A block of the old shape: two regions, and the reader that names none reads them.
    const { buffer } = createSharedBlock({ instructions: 'You draw.', notes: 'the notes' });
    const shared = readSharedBlock(buffer);
    assert.deepEqual(shared.regions, ['instructions', 'notes']);
    assert.equal(shared.text('notes'), 'the notes');
});

test('the flag of the cancellation is in the block', () => {
    const { buffer } = createSharedBlock({ instructions: 'You draw.' });
    const shared = readSharedBlock(buffer);
    assert.equal(shared.cancelled(), false);
    shared.cancel();
    assert.equal(shared.cancelled(), true);
});

test('a block that is not a shared buffer is refused', () => {
    assert.throws(() => readSharedBlock(Buffer.alloc(8)), /not a SharedArrayBuffer/);
    if (!sharedAvailable()) return;
    const broken = new SharedArrayBuffer(16);
    new Int32Array(broken)[0] = 0;
    assert.throws(() => readSharedBlock(broken), /wrong mark/);
});
