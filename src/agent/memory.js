/**
 * @file src/agent/memory.js
 * @module agent/memory
 * @purpose The memory of the work of a sub-agent: the files it made and the answers it gave.
 *
 *   The work of a sub-agent is text, and the text reaches the disk at once — or not at all.
 *   A sub-agent that wrote `styles.scss` in its answer, and whose thread was cut before
 *   the answer reached the parent, has lost the work: the file is not on the disk, and the
 *   parent never learns that it exists.
 *
 *   This module is that memory. Every file the sub-agent writes goes here first, and the
 *   memory lives in the directory of the work — it dies with the work, like everything
 *   else of it, and it is **not** the RAM of the process: it is on the disk, so a work
 *   that was paused and continued finds the file it made before.
 *
 *   The memory has two halves:
 *
 *   - the **files**: the text of the files the sub-agent made, by their path. A stage that
 *     needs a file the disk does not have takes it from here.
 *   - the **answers**: the answers of the sub-agent, by the goal they belong to. A work
 *     that is continued does not pay for an answer it already has.
 *
 *   The memory of the process is the RAM-disk of the house: the file is written there
 *   first, and the disk of the work is the mirror of it. The process memory is the newer
 *   one; the disk is what a continued work finds.
 *
 * @depends node:path, node:fs/promises, access/ramdisk
 * @usedBy agent/core, agent/tools
 * @exports WORK_MEMORY_DIR, memoryDirectory, openMemory, memoryFilePath, memoryAnswerName
 * @ai.tags house, memory, ram, reuse
 * @ai.hint io
 * @changed 2026-11-28 Память работы: файлы из RAM и ответы, которые не платят дважды.
 */

import path from 'node:path';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { createRamdiskFileSystem } from '@u2ai/shared/ramdisk';

/** The name of the directory of the memory of the work, inside the work directory. */
export const WORK_MEMORY_DIR = 'memory';

/** The name of the directory of the files of the memory, inside the memory. */
const FILES_DIR = 'files';

/** The name of the directory of the answers of the memory, inside the memory. */
const ANSWERS_DIR = 'answers';

/** The most bytes one file of the memory may take. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/**
 * The directory of the memory of the work.
 *
 * The directory of the work is the ground of the memory: `work/<id>/memory`. The work
 * that names no directory keeps its memory in the memory of the process alone.
 *
 * @param {string} root the working directory of the project
 * @param {string} [id] the identifier of the work
 * @returns {string} the absolute path, or an empty string when there is no directory
 * @exports
 * @ai.hint pure
 */
export function memoryDirectory(root, id = '') {
    const base = String(root ?? '').trim();
    if (!base) return '';
    const name = String(id ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_');
    return path.resolve(base, name ? path.join(name, WORK_MEMORY_DIR) : WORK_MEMORY_DIR);
}

/**
 * The path of a file of the memory.
 *
 * The path of the project is kept as it is, under a directory of its own: two files of
 * different directories may have the same name, and the memory has to tell them apart.
 *
 * @param {string} dir the directory of the memory
 * @param {string} rel the path of the file, relative to the project
 * @returns {string} the absolute path
 * @exports
 * @ai.hint pure
 */
export function memoryFilePath(dir, rel) {
    const clean = String(rel ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    // The path of the project inside the memory: `a/b.css` -> `a__b.css`.
    const flat = clean.replace(/\//g, '__').replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(dir, FILES_DIR, flat || 'file');
}

/**
 * The name of the file of an answer of the memory.
 *
 * @param {string} goal the goal of the work
 * @returns {string} the name of the file
 * @exports
 * @ai.hint pure
 */
export function memoryAnswerName(goal = '') {
    const name = String(goal ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_') || 'goal';
    return `${name}.json`;
}

/**
 * Open the memory of a work.
 *
 * The memory is a file system in the memory of the process, mirrored on the disk of the
 * work. The disk is the truth: a work that was paused and continued finds its files.
 *
 * @param {{ root?: string, id?: string, capacityBytes?: number }} options
 * @returns {{ dir: string, ram: object, put: Function, get: Function, has: Function,
 *   files: Function, answer: Function, answers: Function }}
 * @exports
 * @ai.hint io
 */
export function openMemory({ root = '', id = '', capacityBytes = 0 } = {}) {
    const dir = memoryDirectory(root, id);
    const ram = createRamdiskFileSystem({ capacityBytes: capacityBytes || undefined });

    /**
     * Put a file into the memory: in the memory of the process and on the disk of the work.
     *
     * @param {string} rel the path of the file, relative to the project
     * @param {string} content the text of the file
     * @returns {Promise<string|null>} the path of the file in the memory, or null
     */
    const put = async (rel, content) => {
        const text = typeof content === 'string' ? content : null;
        if (!text) return null;
        if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return null;
        try {
            await ram.writeFile(rel, Buffer.from(text, 'utf8'));
        } catch {
            // The memory of the process is full: the disk of the work still holds the file.
        }
        if (!dir) return rel;
        try {
            const abs = memoryFilePath(dir, rel);
            await mkdir(path.dirname(abs), { recursive: true });
            // The path of the project travels with the text: the name of the file of the
            // memory is flat, and two files of different directories may share a name.
            await writeFile(abs, `${JSON.stringify({ rel, content: text, at: new Date().toISOString() })}\n`, 'utf8');
        } catch {
            // The work directory is not writable: the memory of the process still holds it.
        }
        return rel;
    };

    /**
     * The text of a file of the memory.
     *
     * The memory of the process comes first: it is the newer one. The disk of the work is
     * the fallback: it is what a continued work finds.
     *
     * @param {string} rel the path of the file, relative to the project
     * @returns {Promise<string|null>} the text of the file, or null when there is none
     */
    const get = async (rel) => {
        try {
            const bytes = await ram.readFile(rel);
            if (bytes?.length) return Buffer.from(bytes).toString('utf8');
        } catch { /* the file is not in the memory of the process */ }
        if (!dir) return null;
        try {
            const text = await readFile(memoryFilePath(dir, rel), 'utf8');
            const parsed = JSON.parse(text);
            return typeof parsed?.content === 'string' ? parsed.content : null;
        } catch {
            return null;
        }
    };

    /**
     * Is a file in the memory?
     *
     * @param {string} rel the path of the file, relative to the project
     * @returns {Promise<boolean>}
     */
    const has = async (rel) => (await get(rel)) !== null;

    /**
     * The files of the memory, by their path in the project.
     *
     * @returns {Promise<string[]>}
     */
    const files = async () => {
        const out = new Set();
        try {
            for (const key of ram.nodes.keys()) {
                out.add(String(key).split(path.sep).join('/'));
            }
        } catch { /* the memory of the process is empty */ }
        if (!dir) return [...out].filter(Boolean);
        try {
            for (const name of await readdir(path.join(dir, FILES_DIR))) {
                const text = await readFile(path.join(dir, FILES_DIR, name), 'utf8').catch(() => null);
                if (!text) continue;
                try {
                    const parsed = JSON.parse(text);
                    if (parsed?.rel) out.add(String(parsed.rel).split(path.sep).join('/'));
                } catch { /* the file of the memory is not json */ }
            }
        } catch { /* the directory of the files is not there */ }
        return [...out].filter(Boolean);
    };

    /**
     * Put an answer of the work into the memory.
     *
     * @param {string} goal the goal of the work
     * @param {object} value the answer
     * @returns {Promise<void>}
     */
    const answer = async (goal, value) => {
        if (!dir) return;
        try {
            const abs = path.join(dir, ANSWERS_DIR, memoryAnswerName(goal));
            await mkdir(path.dirname(abs), { recursive: true });
            await writeFile(abs, `${JSON.stringify(value ?? null, null, 2)}\n`, 'utf8');
        } catch { /* the answer is not remembered: the work goes on */ }
    };

    /**
     * The answer that the memory holds.
     *
     * @param {string} goal the goal of the work
     * @returns {Promise<object|null>}
     */
    const answers = async (goal) => {
        if (!dir) return null;
        try {
            const text = await readFile(path.join(dir, ANSWERS_DIR, memoryAnswerName(goal)), 'utf8');
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
            return null;
        }
    };

    return { dir, ram, put, get, has, files, answer, answers };
}
