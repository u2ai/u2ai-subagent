/**
 * @file test/access-facility.test.js
 * @module test/access-facility
 * @purpose Tests of the access of the sub-agent as a facility of Code Mode.
 *
 *   The sub-agent never touches a file by itself: the parent runs the tools. The facility
 *   is the way the program of Code Mode reaches the files of the project — and the gate of
 *   the writes is the gate of the parent.
 *
 * @depends node:test, node:assert, access/facility, access/fs
 * @ai.tags test, code-mode, access, facility
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';

import {
    accessFacilities,
    accessFacilityCatalog,
    accessFacilityDescriptions,
    ACCESS_FACILITY_NAMES,
} from '../src/access/facility.js';
import { runCodeModeWorker } from '../src/shared/code-mode.js';

/**
 * A project in a temporary directory, with one file in it.
 * @returns {Promise<{ root: string, cleanup: () => Promise<void> }>}
 */
async function scratch() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'subagent-access-'));
    await writeFile(path.join(root, 'note.txt'), 'hello\n', 'utf8');
    await mkdir(path.join(root, 'sub'), { recursive: true });
    await writeFile(path.join(root, 'sub', 'deep.txt'), 'deep\n', 'utf8');
    return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('the catalogue of the access names every call and says what it takes', () => {
    const catalog = accessFacilityCatalog();
    assert.equal(catalog.length, ACCESS_FACILITY_NAMES.length);
    for (const name of ACCESS_FACILITY_NAMES) {
        const entry = catalog.find((item) => item.name === name);
        assert.ok(entry, `the catalogue names ${name}`);
        assert.equal(entry.facility, true);
        assert.ok(entry.summary.length, `${name} says what it does`);
    }
    const described = accessFacilityDescriptions();
    assert.ok(described['access.readFile'].summary.length);
    assert.ok(described['access.writeFile'].arguments.path);
});

test('the program of the sub-agent reads the files of the project through the access', async () => {
    const { root, cleanup } = await scratch();
    try {
        const access = accessFacilities({ root });
        const report = await runCodeModeWorker({
            spec: {
                code: `
                    const list = await library.call('access.listFiles', [{ path: '.' }]);
                    const read = await library.call('access.readFile', [{ path: 'note.txt' }]);
                    return { list, read };
                `,
                tools: [],
                facilities: ['access.listFiles', 'access.readFile'],
            },
            onCall: async () => 'ok',
            onFacility: async (path, args) => await access[path](args ?? {}),
        });
        assert.equal(report.ok, true);
        assert.ok(report.value.list.files.includes('note.txt'));
        assert.equal(report.value.read.content, 'hello\n');
    } finally {
        await cleanup();
    }
});

test('the program of the sub-agent writes through the gate of the parent', async () => {
    const { root, cleanup } = await scratch();
    try {
        const written = [];
        const access = accessFacilities({
            root,
            write: async (rel, content) => {
                written.push(rel);
                return { path: rel, bytes: Buffer.byteLength(content, 'utf8') };
            },
        });
        const report = await runCodeModeWorker({
            spec: {
                code: `
                    const write = await library.call('access.writeFile', [{ path: 'out.txt', content: 'from the program' }]);
                    return { write };
                `,
                tools: [],
                facilities: ['access.writeFile'],
            },
            onCall: async () => 'ok',
            onFacility: async (path, args) => await access[path](args ?? {}),
        });
        assert.equal(report.ok, true);
        // The write went through the gate, and not straight to the disk.
        assert.deepEqual(written, ['out.txt']);
    } finally {
        await cleanup();
    }
});

test('the program of the sub-agent carries the bytes of a file as base64', async () => {
    const { root, cleanup } = await scratch();
    try {
        const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
        await writeFile(path.join(root, 'pic.png'), bytes);
        const access = accessFacilities({ root });
        const report = await runCodeModeWorker({
            spec: {
                code: `
                    const read = await library.call('access.readBytes', [{ path: 'pic.png' }]);
                    const back = library.bytes(read.bytes);
                    return { size: read.size, first: back[0], last: back[6] };
                `,
                tools: [],
                facilities: ['access.readBytes'],
            },
            onCall: async () => 'ok',
            onFacility: async (path, args) => await access[path](args ?? {}),
        });
        assert.equal(report.ok, true);
        assert.equal(report.value.size, 7);
        assert.equal(report.value.first, 0x89);
        assert.equal(report.value.last, 0x10);
    } finally {
        await cleanup();
    }
});

test('the access of the sub-agent refuses a path that leaves the project', async () => {
    const { root, cleanup } = await scratch();
    try {
        const access = accessFacilities({ root });
        await assert.rejects(
            () => access['access.readFile']({ path: '../../etc/passwd' }),
            /outside the project/,
        );
    } finally {
        await cleanup();
    }
});
