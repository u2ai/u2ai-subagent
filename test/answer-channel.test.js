/**
 * @file test/answer-channel.test.js
 * @module test/answer-channel
 * @purpose The answer of a role comes in two channels — the tool and the format — and it is
 *          checked against the schema of the role.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildModelBody } from '../src/openai/client.js';
import { schemaProblems, assertStrictSchema, schemaText } from '../src/agent/schemas.js';
import { runSubAgent } from '../src/agent/core.js';
import { normalizeSpec } from '../src/config/spec.js';

const SCHEMA = {
    type: 'object',
    properties: {
        purpose: { type: 'string' },
        size: { type: ['string', 'null'] },
    },
    required: ['purpose', 'size'],
    additionalProperties: false,
};

/** The client that answers with the calls of the model. */
function clientOf(answer) {
    const config = { model: 'openai/gpt-6.1-terra', baseURL: '', apiKey: '', effort: null, summary: null, retries: 0, timeoutMs: 0 };
    return {
        config,
        async request() {
            return answer;
        },
    };
}

/** The answer of the model that calls the schema as a tool. */
function toolAnswer(name, args, text = '') {
    return {
        text,
        toolCalls: [{ id: 'c-1', callId: 'c-1', name, arguments: args, raw: JSON.stringify(args) }],
    };
}

test('the schema travels as a tool when the role has other tools', () => {
    const body = buildModelBody({
        model: 'm',
        tools: [{ type: 'function', name: 'read_file', parameters: {} }],
        schema: SCHEMA,
        schemaName: 'strategy',
    });
    assert.equal(body.text, undefined);
    const names = body.tools.map((tool) => tool.name);
    assert.deepEqual(names, ['read_file', 'strategy']);
    const schemaTool = body.tools.find((tool) => tool.name === 'strategy');
    assert.equal(schemaTool.strict, true);
    assert.deepEqual(schemaTool.parameters, SCHEMA);
});

test('the schema travels as the rule of the text when the caller says so', () => {
    const body = buildModelBody({
        model: 'm',
        tools: [{ type: 'function', name: 'read_file', parameters: {} }],
        schema: SCHEMA,
        schemaName: 'strategy',
        schemaChannel: 'format',
    });
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.text.format.name, 'strategy');
    assert.equal(body.text.format.strict, true);
    assert.deepEqual(body.text.format.schema, SCHEMA);
    // The schema is not a tool in this channel.
    assert.deepEqual(body.tools.map((tool) => tool.name), ['read_file']);
});

test('the channel auto picks the format when the role has no other tools', () => {
    const body = buildModelBody({ model: 'm', tools: [], schema: SCHEMA });
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.tools, undefined);
});

test('the check of the answer names the problem of the answer', () => {
    assert.deepEqual(schemaProblems({ purpose: 'generate', size: null }, SCHEMA), []);
    const missing = schemaProblems({ purpose: 'generate' }, SCHEMA);
    assert.equal(missing.length, 1);
    assert.match(missing[0], /size/);
    const extra = schemaProblems({ purpose: 'generate', size: null, extra: 1 }, SCHEMA);
    assert.equal(extra.length, 1);
    assert.match(extra[0], /extra/);
    const wrong = schemaProblems({ purpose: 42, size: null }, SCHEMA);
    assert.equal(wrong.length, 1);
    assert.match(wrong[0], /purpose/);
});

test('the check knows a rule that accepts several types', () => {
    assert.deepEqual(schemaProblems({ purpose: 'generate', size: null }, SCHEMA), []);
    assert.deepEqual(schemaProblems({ purpose: 'generate', size: '512x512' }, SCHEMA), []);
});

test('the strictness of the schema is checked', () => {
    assert.deepEqual(assertStrictSchema(SCHEMA), []);
    const loose = { type: 'object', properties: { a: { type: 'string' } } };
    const problems = assertStrictSchema(loose);
    assert.equal(problems.length, 2);
});

test('the names of the fields travel in the prompt as well', () => {
    const text = schemaText(SCHEMA);
    assert.match(text, /purpose: string/);
    assert.match(text, /size: string или null/);
    assert.equal(schemaText(null), '');
});

test('the answer of the role comes back as an object', async () => {
    const report = await runSubAgent({
        spec: normalizeSpec({
            role: { name: 'planner', instructions: 'You plan.', tools: ['read_file'], schema: SCHEMA, schemaName: 'strategy' },
            goal: 'Plan the run.',
            output: { writeGate: false },
        }),
        client: clientOf(toolAnswer('strategy', { purpose: 'generate', size: null })),
        onCall: async () => '',
    });
    assert.deepEqual(report.data, { purpose: 'generate', size: null });
    assert.deepEqual(report.problems, []);
    assert.equal(report.ok, true);
});

test('the answer of the schema that comes as the text is read too', async () => {
    const answer = {
        text: '{"purpose":"edit","size":"512x512"}',
        toolCalls: [],
    };
    const report = await runSubAgent({
        spec: normalizeSpec({
            role: { name: 'planner', instructions: 'You plan.', tools: ['read_file'], schema: SCHEMA, schemaName: 'strategy', schemaChannel: 'format' },
            goal: 'Plan the run.',
            output: { writeGate: false },
        }),
        client: clientOf(answer),
        onCall: async () => '',
    });
    assert.deepEqual(report.data, { purpose: 'edit', size: '512x512' });
    assert.deepEqual(report.problems, []);
});

test('the answer that does not fit the schema is not accepted, and the reason is named', async () => {
    const report = await runSubAgent({
        spec: normalizeSpec({
            role: { name: 'planner', instructions: 'You plan.', tools: ['read_file'], schema: SCHEMA, schemaName: 'strategy' },
            goal: 'Plan the run.',
            output: { writeGate: false },
        }),
        client: clientOf(toolAnswer('strategy', { purpose: 'generate' })),
        onCall: async () => '',
    });
    assert.equal(report.data, null);
    assert.equal(report.problems.length, 1);
    assert.match(report.problems[0], /size/);
});

test('the answer that never came is named as such', async () => {
    const report = await runSubAgent({
        spec: normalizeSpec({
            role: { name: 'planner', instructions: 'You plan.', tools: ['read_file'], schema: SCHEMA, schemaName: 'strategy' },
            goal: 'Plan the run.',
            output: { writeGate: false },
        }),
        client: clientOf({ text: 'I could not plan it.', toolCalls: [] }),
        onCall: async () => '',
    });
    assert.equal(report.data, null);
    assert.equal(report.problems.length, 1);
    assert.match(report.problems[0], /did not answer/);
});
