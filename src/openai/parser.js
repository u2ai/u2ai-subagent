/**
 * @file src/openai/parser.js
 * @module openai/parser
 * @purpose The answers of the model: the text, the calls of the tools and the parts.
 *
 *   The parser is the only place that knows the wire names of the API. Everything above
 *   it speaks in terms of a turn: the text the model said, the tools it asked for and the
 *   parts it attached.
 *
 *   The house reads the answers of the model the same way everywhere: the shared layer
 *   (`@u2ai/shared/openai-responses`) knows the wire, and this module is the face of it
 *   for the sub-agent — the shape the loop of the sub-agent reads.
 *
 * @depends @u2ai/shared/openai-responses
 * @usedBy openai/client
 * @exports parseModelAnswer, textPart, imagePart, modelToolCalls, modelText
 * @ai.tags subagent, openai, parser
 * @ai.hint pure
 */

import {
    extractToolCalls,
    imagePart as sharedImagePart,
    outputText,
    parseResponse,
    textPart as sharedTextPart,
} from '@u2ai/shared/openai-responses';

import { textOf } from '../shared/utils.js';

/**
 * A text part of the input.
 * @param {string} text
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function textPart(text) {
    return sharedTextPart(text);
}

/**
 * An image part of the input: the API takes a data URL, not a file.
 * @param {Buffer|Uint8Array} bytes the bytes of the picture
 * @param {string} [mime] the type of the picture
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function imagePart(bytes, mime = 'image/png') {
    return sharedImagePart(bytes, mime);
}

/**
 * The calls of the tools the model asked for.
 *
 * The id of the call is the id of the item: it is stable from the beginning of the call
 * to its end, so the beginning and the end of one call never met under two names.
 * @param {object} raw the answer of the API
 * @returns {Array<{ id: string|null, callId: string|null, name: string, arguments: object, raw: string }>}
 * @exports
 * @ai.hint pure
 */
export function modelToolCalls(raw = {}) {
    return extractToolCalls(raw);
}

/**
 * The text of the answer of the model.
 * @param {object} raw the answer of the API
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function modelText(raw = {}) {
    return textOf(raw?.output_text) || outputText(raw);
}

/**
 * Parse the answer of the API into the shape the loop reads.
 * @param {object} raw the answer of the API
 * @returns {{ id: string|null, status: string, model: string|null, text: string,
 *   toolCalls: object[], refusal: string, error: object|null, raw: object }}
 * @exports
 * @ai.hint pure
 */
export function parseModelAnswer(raw = {}) {
    const parsed = parseResponse(raw);
    return {
        id: parsed.id,
        status: parsed.status,
        model: parsed.model,
        text: parsed.text,
        toolCalls: parsed.toolCalls,
        refusal: parsed.refusal || textOf(raw?.error?.message),
        error: parsed.error,
        raw: parsed.raw,
    };
}
