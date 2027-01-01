/**
 * @file test/code-repair.test.js
 * @module test/code-repair
 * @purpose Tests of the law of three attempts: the model repairs the program that failed.
 * @depends node:test, node:assert, agent/code-repair, agent/code-mode
 * @ai.tags test, code-mode, repair, attempts
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCodeModeRunner } from '@u2ai/shared/agent-code-mode';
import {
    CODE_REPAIR_ATTEMPTS,
    codeRepairInstructions,
    codeRepairInput,
    extractCode,
    repairProgram,
} from '@u2ai/shared/code-repair';

test('the law of three attempts is three', () => {
    assert.equal(CODE_REPAIR_ATTEMPTS, 3);
});

test('the instructions tell the model to answer with the code alone', () => {
    const note = codeRepairInstructions({ attempt: 2, reason: 'the file is not there' });
    assert.match(note, /nothing else/);
    assert.match(note, /the file is not there/);
    assert.match(note, /attempt 2 of 3/);
});

test('the repair of a MoonBit program asks for MoonBit', () => {
    const note = codeRepairInstructions({ attempt: 2, language: 'moonbit' });
    assert.match(note, /MoonBit/);
    assert.match(note, /call_tool/);
    const input = codeRepairInput({ code: 'let x =', language: 'moonbit' });
    assert.match(input, /```moonbit/);
    const coffee = codeRepairInstructions({ attempt: 2, language: 'coffee' });
    assert.match(coffee, /CoffeeScript 2/);
    const civet = codeRepairInstructions({ attempt: 2, language: 'civet' });
    assert.match(civet, /Civet/);
    assert.match(civet, /async function/);
    assert.match(codeRepairInput({ code: 'x := 1', language: 'civet' }), /```civet/);
    const jsox = codeRepairInstructions({ attempt: 2, language: 'jsox' });
    assert.match(jsox, /JSOX/);
    assert.match(jsox, /data document/);
    assert.match(codeRepairInput({ code: '{a:1}', language: 'jsox' }), /```jsox/);
    const assembly = codeRepairInstructions({ attempt: 2, language: 'assemblyscript' });
    assert.match(assembly, /AssemblyScript/);
    assert.match(assembly, /WebAssembly/);
    assert.match(codeRepairInput({ code: 'export function main(): i64 { return 1; }', language: 'assemblyscript' }), /```assemblyscript/);
    const blood = codeRepairInstructions({ attempt: 2, language: 'blood' });
    assert.match(blood, /Blood/);
    assert.match(blood, /namespace codemode/);
    assert.match(codeRepairInput({ code: 'namespace codemode', language: 'blood' }), /```blood/);
    const typescript = codeRepairInstructions({ attempt: 2, language: 'typescript' });
    assert.match(typescript, /TypeScript/);
    assert.match(typescript, /async function/);
    assert.match(codeRepairInput({ code: 'const x: number = 1;', language: 'ts' }), /```ts/);
});

test('the input carries the program, the cause and the output', () => {
    const input = codeRepairInput({
        code: 'return 1;',
        reason: 'SyntaxError',
        output: 'line one',
        error: 'line two',
        attempt: 2,
    });
    assert.match(input, /```js/);
    assert.match(input, /return 1;/);
    assert.match(input, /SyntaxError/);
    assert.match(input, /line one/);
    assert.match(input, /line two/);
});

test('the code is taken out of the answer of the model', () => {
    // The plain answer.
    assert.equal(extractCode('return 1;'), 'return 1;');
    // The answer in a fence.
    assert.equal(extractCode('```js\nreturn 1;\n```'), 'return 1;');
    assert.equal(extractCode('```\nreturn 1;\n```'), 'return 1;');
    // The answer with prose before the fence.
    assert.equal(extractCode('Here is the fix:\n```js\nreturn 1;\n```'), 'return 1;');
    // The answer with an unclosed fence.
    assert.equal(extractCode('```js\nreturn 1;'), 'return 1;');
    // Nothing at all.
    assert.equal(extractCode(''), '');
    assert.equal(extractCode('   '), '');
});

test('a broken program is repaired by the model and runs again', async () => {
    const repairs = [];
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        // The repair: the first attempt fails, the repaired program works.
        repair: async ({ code, reason, attempt }) => {
            repairs.push({ code, reason, attempt });
            return attempt === 2 ? 'return { fixed: true };' : null;
        },
    });

    // The first program throws; the repaired one does not.
    const answer = await runner({
        code: 'throw new Error("broken");',
    });

    assert.match(answer, /The program ran/);
    assert.match(answer, /2 attempts/);
    // The repair was asked exactly once, and it knew the cause.
    assert.equal(repairs.length, 1);
    assert.equal(repairs[0].attempt, 2);
    assert.match(repairs[0].reason, /broken/);
});

test('three failures stop the run and say why', async () => {
    let asked = 0;
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        repair: async ({ attempt }) => {
            asked += 1;
            return `throw new Error("still broken ${attempt}");`;
        },
    });

    const answer = await runner({ code: 'throw new Error("broken");' });

    assert.match(answer, /did not run/);
    assert.match(answer, /The attempts:/);
    assert.match(answer, /Attempt 1/);
    assert.match(answer, /Attempt 2/);
    assert.match(answer, /Attempt 3/);
    assert.match(answer, /failed three times/);
    // Two repairs were asked for: three attempts, two repairs.
    assert.equal(asked, 2);
});

test('without a repairer there is one attempt only', async () => {
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
    });

    const answer = await runner({ code: 'throw new Error("broken");' });
    assert.match(answer, /did not run/);
    // The house does not blame the task when it had no chance to repair anything.
    assert.doesNotMatch(answer, /failed three times/);
    assert.match(answer, /Fix the program and call it again/);
});

test('a repair that gives the same program back stops the attempts', async () => {
    let asked = 0;
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        repair: async () => {
            asked += 1;
            // The same program: repairing it again would change nothing.
            return 'throw new Error("broken");';
        },
    });

    const answer = await runner({ code: 'throw new Error("broken");' });
    assert.match(answer, /did not run/);
    assert.equal(asked, 1);
});

test('a repair that fails stops the attempts', async () => {
    const runner = createCodeModeRunner({
        execute: async () => 'ok',
        specs: [{ name: 'read_file', description: 'reads a file', parameters: {} }],
        repair: async () => {
            throw new Error('the host is gone');
        },
    });

    const answer = await runner({ code: 'throw new Error("broken");' });
    assert.match(answer, /did not run/);
});

test('the repair asks the model without tools and without a schema', async () => {
    const asked = [];
    const client = {
        responses: {
            create: async (request) => {
                asked.push(request);
                return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'return 2;' }] }] };
            },
        },
    };

    const answer = await repairProgram({
        client,
        code: 'return 1;',
        reason: 'the tool failed',
        attempt: 2,
    });

    assert.equal(answer.ok, true);
    assert.equal(answer.code, 'return 2;');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].tools, null);
    assert.equal(asked[0].schema, null);
    assert.equal(asked[0].stream, false);
});

test('a repair without a client says so', async () => {
    const answer = await repairProgram({ client: null, code: 'return 1;' });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /no client/);
});

test('a repair without a program says so', async () => {
    const client = { responses: { create: async () => ({}) } };
    const answer = await repairProgram({ client, code: '  ' });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /no program/);
});
