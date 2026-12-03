/**
 * @file test/namespaces.test.js
 * @module test/namespaces
 * @purpose The namespaces of the house: what every system brings to the sub-agent.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    dataOfNamespaces,
    facilitiesOfNamespaces,
    namespaceNames,
    namespaceOf,
    normalizeNamespaces,
    roleContractOf,
    rolesOfNamespaces,
    toolRegistry,
    toolsOfNamespaces,
    writeToolsOfNamespaces,
} from '../src/config/namespaces.js';
import { normalizeSpec, specTools } from '../src/config/spec.js';
import { toolSpecOf, toolSpecsOf } from '../src/agent/tools.js';
import { hasActionTools, isReadOnlyTool, isWriteTool } from '../src/agent/gate.js';
import { subAgentInstructions } from '../src/agent/core.js';

/** The spec of a parent that brings one system. */
function specWith(namespaces = {}) {
    return normalizeSpec({
        role: { name: 'artist', instructions: '', tools: ['generate_image', 'read_file'] },
        goal: 'Draw a fox.',
        namespaces,
    });
}

test('a spec without namespaces is a spec of nothing', () => {
    const spec = specWith();
    assert.deepEqual(namespaceNames(spec), []);
    assert.deepEqual(toolsOfNamespaces(spec), []);
    assert.equal(namespaceOf(spec, 'generate_image'), null);
});

test('the namespaces of a spec are normalized', () => {
    const spec = specWith({
        images: {
            roles: { planner: { instructions: 'You plan.', schema: { type: 'object' }, schemaName: 'strategy' } },
            tools: { generate_image: { description: 'Make a picture.', parameters: { type: 'object' }, write: false } },
            facilities: ['images.generate', 'assets.search'],
            data: { purposeMap: 'the map of the purposes' },
        },
    });
    assert.deepEqual(namespaceNames(spec), ['images']);
    const space = spec.namespaces.images;
    assert.equal(space.roles.planner.instructions, 'You plan.');
    assert.equal(space.roles.planner.schemaName, 'strategy');
    assert.deepEqual(space.roles.planner.schema, { type: 'object' });
    assert.deepEqual(space.facilities, ['images.generate', 'assets.search']);
    assert.equal(space.data.purposeMap, 'the map of the purposes');
});

test('the wrong type never throws: a namespace is a namespace', () => {
    const spaces = normalizeNamespaces({ images: 'not a namespace', webdev: 42, '': { tools: {} } });
    assert.deepEqual(Object.keys(spaces), ['images', 'webdev']);
    assert.deepEqual(spaces.images.tools, {});
    assert.deepEqual(spaces.webdev.roles, {});
});

test('the tools of two namespaces are gathered, and the first one wins', () => {
    const spec = specWith({
        images: {
            tools: {
                generate_image: { description: 'Make a picture.', parameters: { type: 'object' } },
                crop_image: { description: 'Cut a picture.', parameters: { type: 'object' } },
            },
        },
        webdev: {
            tools: {
                generate_image: { description: 'Another description.', parameters: { type: 'object' } },
                read_file: { description: 'Read a file.', parameters: { type: 'object' } },
            },
        },
    });
    const tools = toolsOfNamespaces(spec);
    const names = tools.map((tool) => tool.name);
    assert.deepEqual(names, ['generate_image', 'crop_image', 'read_file']);
    const generate = tools.find((tool) => tool.name === 'generate_image');
    assert.equal(generate.namespace, 'images');
    assert.equal(generate.description, 'Make a picture.');
    assert.equal(namespaceOf(spec, 'crop_image'), 'images');
    assert.equal(namespaceOf(spec, 'read_file'), 'webdev');
});

test('the model sees the specification of a tool of a namespace, not a blank one', () => {
    const spec = specWith({
        images: {
            tools: {
                generate_image: {
                    description: 'Make a picture from a prompt.',
                    parameters: {
                        type: 'object',
                        properties: { prompt: { type: 'string', description: 'What the picture shows.' } },
                        required: ['prompt'],
                    },
                },
            },
        },
    });
    const known = toolSpecOf(spec, 'generate_image');
    assert.equal(known.description, 'Make a picture from a prompt.');
    assert.deepEqual(known.parameters.required, ['prompt']);
    // A tool the house does not know keeps the blank spec of the house.
    const unknown = toolSpecOf(spec, 'mystery_tool');
    assert.equal(unknown.description, 'The tool mystery_tool of the project.');
    assert.equal(unknown.parameters.additionalProperties, true);
    // The registry knows the tools of the namespaces.
    assert.equal(toolSpecsOf(spec).has('generate_image'), true);
});

test('a tool marked as writing in a namespace writes', () => {
    const spec = specWith({
        images: {
            tools: {
                generate_image: { description: 'Make a picture.', write: false },
                write_picture: { description: 'Write a picture.', write: true },
            },
        },
    });
    const registry = toolRegistry(spec);
    assert.equal(isWriteTool('write_picture', registry), true);
    assert.equal(isWriteTool('generate_image', registry), false);
    assert.equal(isReadOnlyTool('generate_image', registry), true);
    assert.deepEqual(writeToolsOfNamespaces(spec), ['write_picture']);
});

test('a tool the house does not know acts, but does not write by itself', () => {
    const spec = specWith({
        images: { tools: { generate_image: { description: 'Make a picture.' } } },
    });
    const registry = toolRegistry(spec);
    assert.equal(isWriteTool('mystery_tool', registry), false);
    assert.equal(isReadOnlyTool('mystery_tool', registry), false);
    // It acts: the gate opens for it.
    assert.equal(hasActionTools(['mystery_tool'], registry), true);
    // The base of the house keeps its behaviour.
    assert.equal(isReadOnlyTool('read_file', registry), true);
    assert.equal(isWriteTool('write_file', registry), true);
});

test('a namespace may mark a tool of the house as reading', () => {
    const spec = specWith({
        images: { tools: { batch: { description: 'Many calls.', write: false } } },
    });
    const registry = toolRegistry(spec);
    assert.equal(isWriteTool('batch', registry), false);
    assert.equal(isReadOnlyTool('batch', registry), true);
});

test('the roles of the namespaces are contracts', () => {
    const spec = specWith({
        images: {
            roles: {
                planner: { instructions: 'You plan the strategy.', schema: { type: 'object' }, schemaName: 'strategy' },
            },
        },
    });
    const roles = rolesOfNamespaces(spec);
    assert.equal(roles.length, 1);
    assert.equal(roles[0].namespace, 'images');
    assert.equal(roles[0].instructions, 'You plan the strategy.');
    const contract = roleContractOf(spec, 'planner');
    assert.equal(contract.instructions, 'You plan the strategy.');
    assert.equal(contract.schemaName, 'strategy');
});

test('the name of the role may carry the namespace', () => {
    const spec = specWith({
        images: { roles: { planner: { instructions: 'You plan.' } } },
        webdev: { roles: { planner: { instructions: 'You plan the web.' } } },
    });
    assert.equal(roleContractOf(spec, 'images:planner').instructions, 'You plan.');
    assert.equal(roleContractOf(spec, 'webdev:planner').instructions, 'You plan the web.');
    // Without the namespace the first one wins.
    assert.equal(roleContractOf(spec, 'planner').namespace, 'images');
});

test('the instructions of the contract of the role are spoken by the sub-agent', () => {
    const spec = specWith({
        images: { roles: { artist: { instructions: 'You are the artist of the house.' } } },
    });
    const text = subAgentInstructions(spec);
    assert.match(text, /You are the artist of the house\./);
});

test('the data of the namespaces is shared with the sub-agent', () => {
    const spec = specWith({
        images: { data: { purposeMap: 'the purposes of the house' } },
    });
    const data = dataOfNamespaces(spec);
    assert.equal(data.length, 1);
    assert.equal(data[0].key, 'purposeMap');
    assert.match(subAgentInstructions(spec), /the purposes of the house/);
});

test('the facilities of the namespaces are gathered', () => {
    const spec = specWith({
        images: { facilities: ['images.generate'] },
        webdev: { facilities: ['images.generate', 'access.readFile'] },
    });
    assert.deepEqual(facilitiesOfNamespaces(spec), ['images.generate', 'access.readFile']);
});

test('the tools of the spec still decide what the sub-agent may call', () => {
    const spec = specWith({
        images: { tools: { generate_image: { description: 'Make a picture.' }, crop_image: { description: 'Cut.' } } },
    });
    // The spec names the tools; a namespace adds the specs of them, not more tools.
    assert.deepEqual(specTools(spec), ['generate_image', 'read_file']);
});
