/**
 * @file test/code-libraries-pixels.test.js
 * @module test/code-libraries-pixels
 * @purpose Tests of the libraries of the pictures in the sandbox of Code Mode.
 * @depends node:test, node:assert, shared/code-libraries, shared/code-mode, shared/code-pixels
 * @ai.tags test, code-mode, libraries, pixels, colors
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLibraryBridge } from '../src/shared/code-libraries.js';
import { runCodeModeWorker } from '../src/shared/code-mode.js';
import { pixelCompare, pixelResize, pixelMetadata } from '../src/shared/code-pixels.js';
import { colorConvert, colorFormat } from '../src/shared/code-colors.js';

/**
 * One call of the bridge, parsed.
 * @param {object} bridge
 * @param {string} path
 * @param {unknown[]} args
 * @returns {Promise<object>}
 */
async function call(bridge, path, args = []) {
    return JSON.parse(await bridge.call(path, JSON.stringify(args)));
}

/**
 * The bytes of a picture of one colour, as base64.
 * @param {number} width
 * @param {number} height
 * @param {[number, number, number]} rgb
 * @returns {Promise<string>}
 */
async function pictureOf(width, height, [r, g, b]) {
    const sharp = (await import('sharp')).default;
    const buffer = await sharp({
        create: { width, height, channels: 4, background: { r, g, b, alpha: 1 } },
    }).png().toBuffer();
    return buffer.toString('base64');
}

test('two pictures are compared and the difference is counted', async () => {
    const bridge = createLibraryBridge({});
    const left = await pictureOf(8, 8, [255, 0, 0]);
    const right = await pictureOf(8, 8, [255, 0, 0]);
    const answer = await call(bridge, 'pixels.compare', [{
        left, right, width: 8, height: 8, diff: true,
    }]);
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.equal(answer.value.diff, 0);
    assert.equal(answer.value.ratio, 0);
    // The picture of the difference came back as bytes.
    assert.ok(typeof answer.value.diffImage === 'string');
});

test('two different pictures are compared and the difference is counted', async () => {
    const bridge = createLibraryBridge({});
    const left = await pictureOf(8, 8, [255, 0, 0]);
    const right = await pictureOf(8, 8, [0, 255, 0]);
    const answer = await call(bridge, 'pixels.compare', [{
        left, right, width: 8, height: 8, diff: true,
    }]);
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.equal(answer.value.diff, 64);
    assert.equal(answer.value.ratio, 1);
});

test('a comparison without the size says what is missing', async () => {
    const bridge = createLibraryBridge({});
    const answer = await call(bridge, 'pixels.compare', [{ left: 'AAAA', right: 'AAAA' }]);
    assert.equal(answer.ok, false);
    assert.match(answer.error, /size/);
});

test('a picture is resized and its new size comes back', async () => {
    const bridge = createLibraryBridge({});
    const image = await pictureOf(16, 16, [10, 20, 30]);
    const answer = await call(bridge, 'pixels.resize', [{
        image, width: 8, height: 8,
    }]);
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.equal(answer.value.width, 8);
    assert.equal(answer.value.height, 8);
    assert.ok(typeof answer.value.bytes === 'string');
});

test('the size of a picture is read without the whole of it', async () => {
    const image = await pictureOf(12, 7, [1, 2, 3]);
    const answer = await pixelMetadata({ image });
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.equal(answer.width, 12);
    assert.equal(answer.height, 7);
});

test('the colours are converted into one space', async () => {
    const answer = await colorConvert({ text: '#ff0000', space: 'oklch' });
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.ok(Math.abs(answer.color.l - 0.6279553639214311) < 1e-9);
    assert.ok(Math.abs(answer.color.h - 29.233880279627854) < 1e-9);
});

test('a colour is written as the house writes it', async () => {
    const answer = await colorFormat({ text: 'rgb(255 0 0)' });
    assert.equal(answer.ok, true, answer.error ?? '');
    assert.equal(answer.hex, '#ff0000');
});

test('a space the house does not know is refused by name', async () => {
    const answer = await colorConvert({ text: '#ff0000', space: 'nosuchspace' });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /nosuchspace/);
});

test('the program compares the pictures through the sandbox', async () => {
    const sharp = (await import('sharp')).default;
    const left = (await sharp({
        create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    }).png().toBuffer()).toString('base64');
    const right = (await sharp({
        create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
    }).png().toBuffer()).toString('base64');

    const report = await runCodeModeWorker({
        spec: {
            code: `
                const answer = await library.call('pixels.compare', [{
                    left: '${left}',
                    right: '${right}',
                    width: 4,
                    height: 4,
                }]);
                return answer;
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.equal(report.value.diff, 16);
});

test('the program reads the colour through the sandbox', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const color = await library.call('colors.convert', [{ text: '#ff0000', space: 'oklch' }]);
                const hex = await library.call('colors.format', [{ text: 'rgb(255 0 0)' }]);
                return { color, hex };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.ok(Math.abs(report.value.color.color.l - 0.6279553639214311) < 1e-9);
    assert.equal(report.value.hex.hex, '#ff0000');
});
