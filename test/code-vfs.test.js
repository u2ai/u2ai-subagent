/**
 * @file test/code-vfs.test.js
 * @module test/code-vfs
 * @purpose Tests of the virtual file system of the sandbox and of the launchers of the
 *          house that turn its flag on.
 * @depends node:test, node:assert, node:path, node:fs/promises, shared/code-mode,
 *          shared/code-vfs
 * @ai.tags test, code-mode, vfs, filesystem, launchers
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { runCodeModeWorker } from '../src/shared/code-mode.js';
import { vfsAvailable, vfsPath, vfsPaths, vfsTarget } from '../src/shared/code-vfs.js';

test('the paths of the VFS are POSIX-стиль и абсолютные', () => {
    assert.equal(vfsPath('/data/file.txt'), '/data/file.txt');
    assert.equal(vfsPath('data/file.txt'), '/data/file.txt');
    assert.equal(vfsPath('/'), '/');
    assert.equal(vfsPath(''), '/');
    assert.equal(vfsPath('/data/'), '/data');
});

test('the VFS says honestly whether it is there', async () => {
    const available = await vfsAvailable();
    assert.equal(typeof available, 'boolean');
    // The module is experimental: без флага его нет, и это не ошибка.
    if (!available) {
        const paths = vfsPaths(null);
        assert.equal(paths.mounted, false);
        assert.equal(paths.mountPoint, null);
    }
});

test('the VFS of the sandbox works, and the program sees it', async () => {
    const report = await runCodeModeWorker({
        spec: {
            vfs: true,
            code: `
                if (!vfs.available) return { skipped: vfs.reason };
                await vfs.mkdir('/data', { recursive: true });
                await vfs.writeText('/data/hello.txt', 'Hello VFS');
                const text = await vfs.readText('/data/hello.txt');
                const listing = await vfs.readdir('/data');
                const stat = await vfs.stat('/data/hello.txt');
                return { text, listing, size: stat.size, isFile: stat.isFile };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    if (report.value.skipped) {
        // The Node.js of this machine does not know the VFS: the program says so.
        assert.match(report.value.skipped, /not available/i);
        return;
    }
    assert.equal(report.value.text, 'Hello VFS');
    assert.deepEqual(report.value.listing, ['hello.txt']);
    assert.equal(report.value.size, 9);
    assert.equal(report.value.isFile, true);
});

test('without the flag the program sees that the VFS is not there', async () => {
    const report = await runCodeModeWorker({
        spec: {
            vfs: false,
            code: 'return { available: vfs.available, reason: vfs.reason ?? null };',
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.equal(report.value.available, false);
    assert.match(report.value.reason, /not available/i);
});

test('the RAM-FS writes the text as the text', async () => {
    const report = await runCodeModeWorker({
        spec: {
            code: `
                await fs.mkdir('/data', { recursive: true });
                await fs.writeText('/data/hello.txt', 'Hello RAM');
                const text = await fs.readText('/data/hello.txt');
                const listing = await fs.readdir('/data');
                return { text, listing };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    assert.equal(report.value.text, 'Hello RAM');
    assert.deepEqual(report.value.listing, ['hello.txt']);
});

test('the synchronous calls of the VFS work as well as the asynchronous ones', async () => {
    // **Это ловушка, и она стоила работы.** После монтирования сам экземпляр VFS
    // отвечает `ENOENT` на свой корень — и синхронные вызовы не исключение. Если они
    // идут через экземпляр, а не через точку монтирования, они молча ломаются.
    const report = await runCodeModeWorker({
        spec: {
            vfs: true,
            code: `
                if (!vfs.available) return { skipped: vfs.reason };
                await vfs.mkdir('/sync', { recursive: true });
                vfs.writeTextSync('/sync/hello.txt', 'Hello sync');
                const text = vfs.readTextSync('/sync/hello.txt');
                const listing = vfs.readdirSync('/sync');
                const exists = vfs.existsSync('/sync/hello.txt');
                const missing = vfs.existsSync('/sync/nope.txt');
                const stat = vfs.statSync('/sync/hello.txt');
                return { text, listing, exists, missing, size: stat.size };
            `,
            tools: [],
        },
        onCall: async () => 'ok',
    });
    assert.equal(report.ok, true, report.error ?? '');
    if (report.value.skipped) {
        assert.match(report.value.skipped, /not available/i);
        return;
    }
    assert.equal(report.value.text, 'Hello sync');
    assert.deepEqual(report.value.listing, ['hello.txt']);
    assert.equal(report.value.exists, 'true');
    assert.equal(report.value.missing, 'false');
    assert.equal(report.value.size, 'Hello sync'.length);
});

test('the program may not walk out of the sandbox through the VFS', async () => {
    const report = await runCodeModeWorker({
        spec: {
            vfs: true,
            code: `
                const probe = (fn) => {
                    try { return String(fn()); } catch (error) { return 'BLOCKED:' + error.constructor.name; }
                };
                return {
                    viaVfs: probe(() => vfs.readFile.constructor('return typeof process')()),
                    viaMount: probe(() => vfs.mountPoint.constructor('return typeof process')()),
                    viaRoot: probe(() => vfs.root.constructor('return typeof process')()),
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

test('the target of the VFS lies under the mount point', async () => {
    const vfs = await createVfsForTest();
    if (!vfs) return;
    try {
        const target = vfsTarget(vfs, '/data/file.txt');
        assert.ok(target.endsWith('/data/file.txt'));
        // The mount point is the beginning of every пути.
        assert.ok(target.startsWith(vfs.mountPoint));
        // The root itself is the mount point.
        assert.equal(vfsTarget(vfs, '/'), vfs.mountPoint);
    } finally {
        try {
            vfs.instance.unmount();
        } catch { /* the sandbox is gone */ }
    }
});

/**
 * The VFS of the test: он есть только там, где Node.js знает флаг.
 *
 * @returns {Promise<object|null>}
 */
async function createVfsForTest() {
    const { createVfs } = await import('../src/shared/code-vfs.js');
    if (!process.allowedNodeEnvironmentFlags?.has('--experimental-vfs')) return null;
    return await createVfs({ mount: true });
}
