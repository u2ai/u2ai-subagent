/**
 * @file src/access/facility.js
 * @module access/facility
 * @purpose The access of the sub-agent as a facility of Code Mode: the program may read and
 *          write the files of the project and run the commands in it.
 *
 *   The sandbox of Code Mode has no `import`, no `require` and no `fs`: the realm of
 *   `node:vm` cannot reach the disk at all. That is the point of the sandbox — but it also
 *   means that a program cannot do the one thing programs are for.
 *
 *   The **access** of the run is the door between the model and the machine: the files and
 *   the commands under one root, with their rights and their limits. So the program gets it
 *   as a **facility**: the calls travel back to the parent over the frame protocol, the
 *   parent runs them through the access, and the answer comes back as plain data.
 *
 *   The rule of the border stays: nothing of the host crosses it. The program names a call
 *   and gives plain data; the parent answers with plain data. A path is a string, a file
 *   is a string, the answer of a command is a string — and the bytes of a picture travel
 *   as base64, because bytes are not text.
 *
 *   The sub-agent never touches a file by itself: the parent runs the tools. So the gate
 *   of the writes is a parameter: the parent passes the write it would have done itself,
 *   and the program writes through it.
 *
 * @depends access/fs
 * @usedBy agent/core, client/interface
 * @exports ACCESS_FACILITY_NAMES, accessFacilities, accessFacilityCatalog,
 *          accessFacilityDescriptions
 * @ai.tags house, code-mode, access, facility
 * @ai.hint io
 * @changed 2026-11-28 Доступ прогона стал возможностью Code Mode: программа читает и пишет
 *                       файлы и запускает команды через родителя.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import {
    resolvePath,
    listFiles,
    readText,
    writeText,
    findLines,
    searchFiles,
    makeDirectory,
    copyPath,
} from './fs.js';

/**
 * The names of the calls of the access.
 *
 * They are named like the libraries are: `access.readFile`, `access.writeFile`. The dot
 * says what it is, and the program reaches it the same way it reaches a library — by its
 * name and its member.
 *
 * @type {ReadonlyArray<string>}
 * @exports
 */
export const ACCESS_FACILITY_NAMES = Object.freeze([
    'access.readFile',
    'access.writeFile',
    'access.readBytes',
    'access.writeBytes',
    'access.listFiles',
    'access.exists',
    'access.findLine',
    'access.search',
    'access.makeDir',
    'access.copy',
    'access.run',
]);

/**
 * The description of one call of the access: what it takes and what it answers.
 *
 * @type {Readonly<Record<string, { summary: string, arguments: object }>>}
 */
const CALLS = Object.freeze({
    'access.readFile': Object.freeze({
        summary: 'Read a text file of the project and answer with its text.',
        arguments: Object.freeze({ path: 'The path of the file, relative to the root of the project.' }),
    }),
    'access.writeFile': Object.freeze({
        summary: 'Write a text file of the project.',
        arguments: Object.freeze({
            path: 'The path of the file, relative to the root of the project.',
            content: 'The text of the file.',
        }),
    }),
    'access.readBytes': Object.freeze({
        summary: 'Read a file of the project and answer with its bytes, in base64.',
        arguments: Object.freeze({ path: 'The path of the file, relative to the root of the project.' }),
    }),
    'access.writeBytes': Object.freeze({
        summary: 'Write the bytes of a file of the project. The bytes travel in base64.',
        arguments: Object.freeze({
            path: 'The path of the file, relative to the root of the project.',
            bytes: 'The bytes of the file, in base64.',
        }),
    }),
    'access.listFiles': Object.freeze({
        summary: 'List the files of the project.',
        arguments: Object.freeze({ path: 'The directory to list. Empty means the root.' }),
    }),
    'access.exists': Object.freeze({
        summary: 'Answer whether a path of the project exists.',
        arguments: Object.freeze({ path: 'The path, relative to the root of the project.' }),
    }),
    'access.findLine': Object.freeze({
        summary: 'Find the lines of a file that hold a piece of text.',
        arguments: Object.freeze({
            path: 'The path of the file, relative to the root of the project.',
            text: 'The text to look for.',
        }),
    }),
    'access.search': Object.freeze({
        summary: 'Find the files of the project whose text holds a piece of it.',
        arguments: Object.freeze({
            query: 'What to look for.',
            scope: 'The directory to search in. Empty means the root.',
        }),
    }),
    'access.makeDir': Object.freeze({
        summary: 'Make a directory of the project.',
        arguments: Object.freeze({ path: 'The path of the directory, relative to the root.' }),
    }),
    'access.copy': Object.freeze({
        summary: 'Copy a file of the project to another place.',
        arguments: Object.freeze({
            from: 'The path of the source, relative to the root.',
            to: 'The path of the copy, relative to the root.',
        }),
    }),
    'access.run': Object.freeze({
        summary: 'Run a program in the working directory of the project and answer with its output.',
        arguments: Object.freeze({
            command: 'The program to run.',
            args: 'The arguments of the program, as an array of strings.',
            timeoutMs: 'How long the program may run. Default 120000.',
        }),
    }),
});

/**
 * The catalogue of the access: what the program may call and what each call takes.
 *
 * @returns {Array<{ name: string, available: boolean, operations: string[], facility: boolean,
 *   summary: string, arguments: object }>}
 * @exports
 * @ai.hint pure
 */
export function accessFacilityCatalog() {
    return ACCESS_FACILITY_NAMES.map((name) => ({
        name,
        available: true,
        operations: [],
        facility: true,
        summary: CALLS[name]?.summary ?? '',
        arguments: CALLS[name]?.arguments ?? {},
    }));
}

/**
 * The description of the calls of the access, as the catalogue of the program wants it.
 *
 * The name of a call does not tell the program what the call does: it reads the catalogue
 * and decides by the description. So the description travels with the facility — the model
 * sees what the access offers and what each call takes.
 *
 * @returns {Record<string, { summary: string, arguments: object }>}
 * @exports
 * @ai.hint pure
 */
export function accessFacilityDescriptions() {
    const out = {};
    for (const name of ACCESS_FACILITY_NAMES) {
        out[name] = {
            summary: CALLS[name]?.summary ?? '',
            arguments: CALLS[name]?.arguments ?? {},
        };
    }
    return out;
}

/**
 * The facilities of the access, bound to one root.
 *
 * The calls go through the **access** of the run, not through the disk: у access есть свои
 * права и свои лимиты, и программа Code Mode не должна их обходить.
 *
 * The writes, though, are not the writes of the access alone: they are the writes of the
 * **role** — the parent passes the gate it would have used itself, and the program writes
 * through it. A program must not be able to write where a role may not.
 *
 * @param {{ root?: string, env?: object, timeoutMs?: number,
 *   write?: (rel: string, content: string) => Promise<unknown>,
 *   writeBytes?: (rel: string, bytes: Uint8Array) => Promise<unknown> }} [options]
 *   `write` is the gate of the role: it is called instead of the write of the access.
 * @returns {Record<string, (args: object) => Promise<unknown>>}
 * @exports
 * @ai.hint io
 */
export function accessFacilities({
    root = process.cwd(),
    env = process.env,
    timeoutMs = 120_000,
    write = null,
    writeBytes = null,
} = {}) {
    const base = path.resolve(String(root ?? process.cwd()));

    /**
     * The path of a call: a string inside the root.
     *
     * @param {unknown} value
     * @returns {string}
     */
    const relOf = (value) => {
        const text = String(value ?? '').trim();
        if (!text) return '';
        return text.replace(/\\/g, '/');
    };

    /**
     * Run a program in the working directory and answer with its output.
     *
     * The program is started without a shell: the arguments are the arguments, and nothing
     * else may reach the command line.
     *
     * @param {string} command the program to run
     * @param {string[]} args the arguments of the program
     * @param {number} limit the time the program may run
     * @returns {Promise<{ ok: boolean, code: number, stdout: string, stderr: string, timedOut: boolean }>}
     */
    const run = (command, args, limit) => new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(command, args, {
                cwd: base,
                env,
                shell: false,
                stdin: 'ignore',
                windowsHide: true,
            });
        } catch (error) {
            reject(error);
            return;
        }
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, limit);
        timer.unref?.();
        child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
        child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
        child.on('error', (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
                ok: code === 0 && !timedOut,
                code: Number.isInteger(code) ? code : 1,
                stdout,
                stderr,
                timedOut,
            });
        });
    });

    return {
        'access.readFile': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const text = await readText(base, rel);
            return { ok: true, path: rel, content: text };
        },
        'access.writeFile': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const content = typeof args.content === 'string' ? args.content : '';
            if (typeof write === 'function') {
                const answer = await write(rel, content);
                return {
                    ok: true,
                    path: rel,
                    bytes: Buffer.byteLength(content, 'utf8'),
                    ...(answer && typeof answer === 'object' ? answer : {}),
                };
            }
            const path2 = await writeText(base, rel, content);
            return { ok: true, path: path2, bytes: Buffer.byteLength(content, 'utf8') };
        },
        'access.readBytes': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const { abs } = resolvePath(base, rel);
            const raw = await import('node:fs/promises').then((fs) => fs.readFile(abs));
            return { ok: true, path: rel, bytes: Buffer.from(raw).toString('base64'), size: raw.byteLength };
        },
        'access.writeBytes': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const bytes = Buffer.from(String(args.bytes ?? ''), 'base64');
            if (typeof writeBytes === 'function') {
                await writeBytes(rel, new Uint8Array(bytes));
                return { ok: true, path: rel, bytes: bytes.byteLength };
            }
            const { abs } = resolvePath(base, rel, { forWrite: true });
            const fs = await import('node:fs/promises');
            await fs.mkdir(path.dirname(abs), { recursive: true });
            await fs.writeFile(abs, bytes);
            return { ok: true, path: rel, bytes: bytes.byteLength };
        },
        'access.listFiles': async (args = {}) => {
            const rel = relOf(args.path);
            const files = await listFiles(base, { path: rel || '.', depth: 3 });
            return { ok: true, path: rel || '.', files };
        },
        'access.exists': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: true, exists: false };
            const { abs } = resolvePath(base, rel);
            const found = await import('node:fs/promises').then((fs) => fs.stat(abs).catch(() => null));
            return { ok: true, path: rel, exists: Boolean(found) };
        },
        'access.findLine': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const hits = await findLines(base, rel, String(args.text ?? ''));
            return { ok: true, path: rel, lines: hits };
        },
        'access.search': async (args = {}) => {
            const query = String(args.query ?? '').trim();
            if (!query) return { ok: true, matches: [] };
            const matches = await searchFiles(base, query, { path: relOf(args.scope) || '.' });
            return { ok: true, query, matches };
        },
        'access.makeDir': async (args = {}) => {
            const rel = relOf(args.path);
            if (!rel) return { ok: false, error: 'The path is empty.' };
            const made = await makeDirectory(base, rel);
            return { ok: true, path: made };
        },
        'access.copy': async (args = {}) => {
            const from = relOf(args.from);
            const to = relOf(args.to);
            if (!from || !to) return { ok: false, error: 'The path is empty.' };
            const copied = await copyPath(base, from, to);
            return { ok: true, from, to: copied };
        },
        'access.run': async (args = {}) => {
            const command = String(args.command ?? '').trim();
            if (!command) return { ok: false, error: 'The command is empty.' };
            const list = Array.isArray(args.args) ? args.args.map((item) => String(item)) : [];
            const limit = Number.isSafeInteger(Number(args.timeoutMs)) && Number(args.timeoutMs) > 0
                ? Number(args.timeoutMs)
                : timeoutMs;
            const answer = await run(command, list, limit);
            return answer;
        },
    };
}
