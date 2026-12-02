/**
 * @file test/code-libraries-math.test.js
 * @module test/code-libraries-math
 * @purpose Tests of the libraries of plain data in the sandbox of Code Mode.
 * @depends node:test, node:assert, shared/code-libraries, shared/code-mode, shared/code-math
 * @ai.tags test, code-mode, libraries, math, formats
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLibraryBridge, libraryCatalog, FACADE_LIBRARIES } from '../src/shared/code-libraries.js';
import { runCodeModeWorker } from '../src/shared/code-mode.js';
import {
    MATH_NAMES,
    MATRIX_NAMES,
    mathMean,
    mathMedian,
    mathStdev,
    mathVariance,
    mathQuantile,
    mathCorr,
    mathLinear,
    mathClamp,
    mathLerp,
    mathDeg,
    mathRad,
    mathErf,
    mathGamma,
    mathGammaln,
} from '../src/shared/code-math.js';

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

test('the catalogue names the libraries of the house', async () => {
    const catalog = await libraryCatalog();
    const names = catalog.map((entry) => entry.name);
    assert.ok(names.includes('math'));
    assert.ok(names.includes('pixels'));
    assert.ok(names.includes('colors'));
    assert.ok(names.includes('formats'));
    // The native libraries are still there.
    assert.ok(names.includes('canvas'));
    assert.ok(names.includes('magick'));
    assert.ok(names.includes('openvector'));
});

test('a facade of the data names its own operations', async () => {
    const bridge = createLibraryBridge({});
    const catalog = await bridge.catalog();
    const math = catalog.find((entry) => entry.name === 'math');
    assert.ok(math);
    assert.equal(math.plain, true);
    // The catalogue shows the operations the program may call.
    assert.ok(math.operations.includes('mean'));
    assert.ok(math.operations.includes('determinant'));
    assert.ok(math.operations.includes('erf'));
    // The raw members of the module behind it are not in the catalogue: программа
    // работает с плоскими данными, а не с членами модуля.
    assert.ok(!math.operations.includes('mathMean'));
});

test('every facade names its functions, and every function is callable', async () => {
    for (const [name, facade] of Object.entries(FACADE_LIBRARIES)) {
        for (const operation of facade.names) {
            assert.equal(
                typeof facade.functions[operation],
                'function',
                `the facade ${name} has no function ${operation}`,
            );
        }
    }
});

test('the statistics of the house are right', () => {
    assert.equal(mathMean([1, 2, 3]), 2);
    assert.equal(mathMean([]), null);
    // The junk is not counted: `null` is not a number, and its absence is visible.
    assert.equal(mathMean([1, null, 3]), 2);
    assert.equal(mathMean([1, 'x', 3, NaN]), 2);
    assert.equal(mathMedian([1, 2, 3]), 2);
    assert.equal(mathMedian([1, 2, 3, 4]), 2.5);
    assert.equal(mathMedian([]), null);
    // The sample standard deviation of the classic set.
    assert.ok(Math.abs(mathStdev([2, 4, 4, 4, 5, 5, 7, 9]) - 2.138089935299395) < 1e-12);
    assert.ok(Math.abs(mathVariance([2, 4, 4, 4, 5, 5, 7, 9]) - 2.138089935299395 ** 2) < 1e-12);
});

test('the quantile of the house is the linear interpolation one', () => {
    assert.equal(mathQuantile([1, 2, 3, 4], 0.5), 2.5);
    assert.equal(mathQuantile([1, 2, 3, 4], 0), 1);
    assert.equal(mathQuantile([1, 2, 3, 4], 1), 4);
    assert.equal(mathQuantile([1, 2, 3, 4], 0.25), 1.75);
    assert.equal(mathQuantile([], 0.5), null);
});

test('the correlation and the line of the house are right', () => {
    assert.equal(mathCorr([1, 2, 3], [2, 4, 6]), 1);
    assert.equal(mathCorr([1, 2, 3], [6, 4, 2]), -1);
    assert.equal(mathCorr([1], [1]), null);
    const line = mathLinear([1, 2, 3], [2, 4, 6]);
    assert.equal(line.slope, 2);
    assert.equal(line.intercept, 0);
    assert.equal(line.r2, 1);
});

test('the simple arithmetic of the house is right', () => {
    assert.equal(mathClamp(5, 0, 10), 5);
    assert.equal(mathClamp(-5, 0, 10), 0);
    assert.equal(mathClamp(50, 0, 10), 10);
    assert.equal(mathLerp(0, 10, 0.5), 5);
    assert.equal(mathDeg(Math.PI), 180);
    assert.equal(mathRad(180), Math.PI);
});

test('the program counts instead of guessing', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const mean = await library.call('math.mean', [[1, 2, 3]]);
                const median = await library.call('math.median', [[1, 2, 3, 4]]);
                const determinant = await library.call('math.determinant', [[[1, 2], [3, 4]]]);
                const inverse = await library.call('math.inverse', [[[1, 2], [3, 4]]]);
                return { mean, median, determinant, inverse };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.equal(report.value.mean, 2);
    assert.equal(report.value.median, 2.5);
    assert.equal(report.value.determinant, -2);
    // The inverse came back as plain data, not as an id: у фасада нет хэндлов.
    assert.ok(Array.isArray(report.value.inverse));
    assert.equal(report.value.inverse.length, 2);
});

test('the program parses and writes the formats of the house', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const parsed = await library.call('formats.parse', ['{"a":1}']);
                const yaml = await library.call('formats.parse', ['a: 1']);
                const toon = await library.call('formats.parse', ['items[2]{name}:']);
                const written = await library.call('formats.encode', [{ a: 1 }, 'json5']);
                const detected = await library.call('formats.detect', ['a: 1']);
                return { parsed, yaml, toon, written, detected };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.deepEqual(report.value.parsed.value, { a: 1 });
    assert.equal(report.value.parsed.format, 'json');
    assert.equal(report.value.detected, 'yaml');
    assert.match(report.value.written.text, /a: 1/);
});

test('an operation that is not there is refused by name', async () => {
    const bridge = createLibraryBridge({});
    const answer = await call(bridge, 'math.nosuch', [[1]]);
    assert.equal(answer.ok, false);
    assert.match(answer.error, /no operation named nosuch/);
});

test('the program still cannot reach the host through the libraries', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const probe = (fn) => {
                    try { return String(fn()); } catch (error) { return 'BLOCKED:' + error.constructor.name; }
                };
                return {
                    viaCall: probe(() => library.call.constructor('return typeof process')()),
                    viaCatalog: probe(() => library.catalog.constructor('return typeof process')()),
                    viaBytes: probe(() => library.bytes.constructor('return typeof process')()),
                };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true);
    for (const [name, value] of Object.entries(report.value)) {
        assert.ok(
            value === 'BLOCKED' || value.startsWith('BLOCKED:') || value === 'undefined',
            `the program walked out through ${name}: ${value}`,
        );
    }
});

test('the names of the mathematics are complete', () => {
    assert.ok(MATH_NAMES.includes('mean'));
    assert.ok(MATH_NAMES.includes('erf'));
    assert.ok(MATRIX_NAMES.includes('determinant'));
    assert.ok(MATRIX_NAMES.includes('svd'));
});

test('the special functions of stdlib are right when stdlib is there', async () => {
    // The stdlib packages are optional: a house without them works, and the function
    // answers with null — «функции нет» — а не с выдуманным числом.
    const erf = await mathErf(1);
    if (erf === null) {
        assert.equal(await mathGamma(5), null);
        return;
    }
    assert.ok(Math.abs(erf - 0.8427007929497149) < 1e-12);
    assert.equal(await mathErf(0), 0);
    assert.equal(await mathGamma(5), 24);
    assert.ok(Math.abs((await mathGammaln(5)) - 3.1780538303479458) < 1e-12);
});
