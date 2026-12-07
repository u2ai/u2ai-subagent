/**
 * @file test/code-libraries.test.js
 * @module test/code-libraries
 * @purpose Tests of the libraries of the house inside the sandbox of Code Mode.
 * @depends node:test, node:assert, shared/code-libraries, shared/code-mode
 * @ai.tags test, code-mode, libraries, sandbox
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryBridge, libraryCatalog, libraryAvailable, LIBRARY_NAMES } from '@u2ai/shared/code-libraries';
import { runCodeModeWorker } from '@u2ai/shared/code-mode';

test('the catalogue names the libraries of the house', async () => {
    const catalog = await libraryCatalog();
    assert.equal(catalog.length, LIBRARY_NAMES.length);
    for (const entry of catalog) {
        assert.ok(LIBRARY_NAMES.includes(entry.name));
        assert.equal(typeof entry.available, 'boolean');
        assert.ok(Array.isArray(entry.operations));
    }
    // The libraries are optional: the catalogue says which ones are really there.
    const here = catalog.filter((entry) => entry.available).map((entry) => entry.name);
    assert.ok(Array.isArray(here));
});

test('a library that is not there is answered honestly', async () => {
    const bridge = createLibraryBridge({ libraries: ['canvas'] });
    const catalog = await bridge.catalog();
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].name, 'canvas');
    // The call names a library that is not in the list: it is refused.
    const answer = JSON.parse(await bridge.call('openvector.CoreSession', '[]'));
    assert.equal(answer.ok, false);
    assert.match(answer.error, /not available here/);
});

test('a call that names nothing is refused', async () => {
    const bridge = createLibraryBridge({});
    const answer = JSON.parse(await bridge.call('', '[]'));
    assert.equal(answer.ok, false);
    assert.match(answer.error, /names nothing/);
});

/**
 * The first native library that is really there.
 *
 * The house has libraries of two kinds: the **native** ones (the canvas, the wasm of
 * ImageMagick, openvector) — их вызовы дают хэндлы, — и the **фасады плоских данных**
 * (математика, пиксели, цвета, форматы), у которых хэндлов нет вовсе. Тест о хэндлах
 * берёт native-библиотеку: у фасада хэндла быть не может.
 *
 * @param {object[]} catalog the catalogue of the bridge
 * @returns {object|null}
 */
function nativePresent(catalog) {
    return catalog.find((entry) => entry.available && entry.plain === false) ?? null;
}

/**
 * The native library that speaks the API of the test: `openvector`.
 *
 * **The test names its library.** The house may have more native libraries installed —
 * `canvas` and `magick` are there too — and the first available one is not necessarily
 * the one that answers `CoreSession`.
 *
 * @param {Array<{ name: string, available: boolean, plain: boolean }>} catalog
 * @returns {{ name: string, available: boolean, plain: boolean }|null}
 */
function openvectorPresent(catalog) {
    return catalog.find((entry) => entry.name === 'openvector' && entry.available) ?? null;
}

test('a member that does not exist is refused', async () => {
    const bridge = createLibraryBridge({});
    // The native library that is really there: the package may not have the canvas.
    const catalog = await bridge.catalog();
    const present = nativePresent(catalog);
    if (!present) {
        // Nothing is installed here: the answer says so, and it is honest.
        const answer = JSON.parse(await bridge.call('canvas.createCanvas', '[]'));
        assert.equal(answer.ok, false);
        assert.match(answer.error, /not installed/);
        return;
    }
    const answer = JSON.parse(await bridge.call(`${present.name}.noSuchMember`, '[]'));
    assert.equal(answer.ok, false);
    assert.match(answer.error, /no member named/);
});

test('a native handle never leaves the host', async () => {
    const bridge = createLibraryBridge({});
    const catalog = await bridge.catalog();
    const present = openvectorPresent(catalog);
    if (!present) return;
    const made = JSON.parse(await bridge.call(`${present.name}.CoreSession`, JSON.stringify([])));
    assert.equal(made.ok, true);
    // The answer is an id, not an object.
    assert.equal(typeof made.value, 'string');
    assert.match(made.value, /^h\d+$/);
    // The handle is on the host side: the table holds it.
    assert.equal(bridge.handles(), 1);
});

test('a handle is used by its id in the path of the next call', async () => {
    const bridge = createLibraryBridge({});
    const catalog = await bridge.catalog();
    const present = openvectorPresent(catalog);
    if (!present) return;
    const made = JSON.parse(await bridge.call(`${present.name}.CoreSession`, JSON.stringify([])));
    const id = made.value;
    const second = JSON.parse(await bridge.call(`${id}.createDocument`, JSON.stringify([])));
    assert.equal(second.ok, true);
    // The document is a handle of its own.
    assert.equal(typeof second.value, 'string');
    assert.notEqual(second.value, id);
});

test('the program reaches the libraries without an import', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const catalog = await library.catalog();
                const here = catalog.filter((item) => item.available).map((item) => item.name);
                return {
                    here,
                    hasRequire: typeof require,
                    hasProcess: typeof process,
                    hasModule: typeof module,
                };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true);
    // The realm cannot load a module: the libraries come through the facade.
    assert.equal(report.value.hasRequire, 'undefined');
    assert.equal(report.value.hasProcess, 'undefined');
    assert.equal(report.value.hasModule, 'undefined');
    assert.ok(Array.isArray(report.value.here));
});

test('the facade of the libraries is not a way out of the sandbox', async () => {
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
                    viaBuffer: probe(() => library.buffer.constructor('return typeof process')()),
                    viaBase64: probe(() => library.base64.constructor('return typeof process')()),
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

test('a failed call throws into the program, and the program goes on', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                let caught = null;
                try {
                    await library.call('no.such.library', []);
                } catch (error) {
                    caught = error.message;
                }
                const catalog = await library.catalog();
                return { caught, count: catalog.length };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true);
    assert.match(report.value.caught, /not available here/);
    assert.ok(report.value.count > 0);
});

test('the canvas of the house draws a picture from the program', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const catalog = await library.catalog();
                const canvasEntry = catalog.find((item) => item.name === 'canvas');
                if (!canvasEntry || !canvasEntry.available) return { skipped: 'canvas is not here' };

                const surface = await library.call('canvas.createCanvas', [16, 8]);
                const ctx = await library.call(surface + '.getContext', ['2d']);
                await library.call(ctx + '.fillRect', [0, 0, 16, 8]);
                const url = await library.call(surface + '.toDataURL', ['image/png']);
                return { skipped: null, url: String(url).slice(0, 24), length: String(url).length };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true);
    if (report.value.skipped) {
        // The package does not have the canvas: the programme says so and stops.
        assert.match(report.value.skipped, /canvas is not here/);
        return;
    }
    // A real PNG came out of the program.
    assert.match(report.value.url, /^data:image\/png;base64,/);
    assert.ok(report.value.length > 100);
});
