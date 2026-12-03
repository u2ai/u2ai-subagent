/**
 * @file test/tool-answer.test.js
 * @module test/tool-answer
 * @purpose The answer of a tool keeps its structure: the parent reads the object, not only
 *          the text.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { runSubAgent } from '../src/agent/core.js';
import { normalizeSpec } from '../src/config/spec.js';

/** The client that answers with the calls of the model: the turns come one after another. */
function clientOf(turns) {
    const list = Array.isArray(turns) ? turns : [turns];
    let asked = 0;
    const config = { model: 'openai/gpt-6.2-sol', baseURL: '', apiKey: '', effort: null, summary: null, retries: 0, timeoutMs: 0 };
    return {
        config,
        async request() {
            const turn = list[Math.min(asked, list.length - 1)];
            asked += 1;
            if (typeof turn === 'string') return { text: turn, toolCalls: [] };
            return { text: '', toolCalls: turn };
        },
    };
}

/** The call of a tool of the model. */
function callOf(name, args = {}) {
    return { id: 'c-1', callId: 'c-1', name, arguments: args, raw: JSON.stringify(args) };
}

/** The spec of a sub-agent with one tool. */
function specOf(tool = 'generate_image') {
    return normalizeSpec({
        role: { name: 'artist', instructions: 'You draw.', tools: [tool] },
        goal: 'Draw a fox.',
        output: { writeGate: false },
    });
}

test('the tool that answers with an object gives the object to the parent', async () => {
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => ({ files: ['.ai/assets/fox.png'], model: 'seedream', route: 'images' }),
    });
    assert.equal(report.tools.length, 1);
    assert.equal(report.tools[0].tool, 'generate_image');
    assert.deepEqual(report.tools[0].data.files, ['.ai/assets/fox.png']);
    assert.equal(report.tools[0].data.model, 'seedream');
});

test('the tool that names its own data gives the data and the text', async () => {
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => ({ text: 'The picture is at .ai/assets/fox.png', data: { files: ['.ai/assets/fox.png'] } }),
    });
    assert.equal(report.tools.length, 1);
    assert.deepEqual(report.tools[0].data.files, ['.ai/assets/fox.png']);
});

test('the tool that answers with a JSON string gives the object to the parent', async () => {
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => JSON.stringify({ files: ['.ai/assets/fox.png'], model: 'seedream' }),
    });
    assert.equal(report.tools.length, 1);
    assert.deepEqual(report.tools[0].data.files, ['.ai/assets/fox.png']);
});

test('the tool that answers with plain text gives no data, and the work goes on', async () => {
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => 'The picture was made.',
    });
    assert.deepEqual(report.tools, []);
    assert.equal(report.ok, true);
    assert.match(report.report, /made/);
});

test('the tool that answers with a phrase that looks like JSON gives no data', async () => {
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => 'It is a {nice} picture.',
    });
    assert.deepEqual(report.tools, []);
});

test('the data of the tools travels through the worker of the parent', async () => {
    // The tools of the house answer with objects — the paths of the pictures — and the
    // parent must see the structure, not a flattened string.
    const report = await runSubAgent({
        spec: specOf(),
        client: clientOf([[callOf('generate_image', { prompt: 'a fox' })], 'The picture is made.']),
        onCall: async () => ({ files: ['a.png'], model: 'm' }),
    });
    assert.ok(Array.isArray(report.tools));
    assert.equal(report.tools[0].tool, 'generate_image');
});
