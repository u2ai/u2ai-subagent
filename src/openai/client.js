/**
 * @file src/openai/client.js
 * @module openai/client
 * @purpose The API client of a sub-agent: one request to the Responses API.
 *
 *   The sub-agent does its own model cycle, so it needs its own client. The client is
 *   small on purpose: the configuration of the model comes from the parent in the spec
 *   (the model, the effort, the backend, the key of the environment), and the client
 *   only has to send the request and answer with the parsed result.
 *
 *   A sub-agent that cannot reach the API says so and stops: it never pretends that the
 *   work is done.
 *
 * @depends node:timers/promises, openai/parser, shared/utils
 * @usedBy agent/core
 * @exports createModelClient, ModelError, modelRequest
 * @ai.tags subagent, openai, client
 * @ai.hint io
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { isModelRefusal, outOfCredit } from '@u2ai/shared/openai-errors';
import { buildResponsesBody } from '@u2ai/shared/openai-responses';
import { intOf, textOf } from '../shared/utils.js';
import { parseModelAnswer, textPart, imagePart } from './parser.js';

/** The error of a request that did not come through. */
export class ModelError extends Error {
    /**
     * @param {string} message the reason
     * @param {{ status?: number|null, retriable?: boolean }} [info]
     */
    constructor(message, info = {}) {
        super(message);
        this.name = 'ModelError';
        this.status = Number.isInteger(info.status) ? info.status : null;
        this.retriable = info.retriable === true;
        this.apiCode = info.apiCode ?? null;
        this.param = info.param ?? null;
    }
}

/**
 * The statuses worth another try.
 */
const RETRIABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/**
 * The delay before the next try.
 * @param {number} attempt the number of the try
 * @param {number|null} retryAfter the `Retry-After` of the answer
 * @returns {number}
 * @exports
 * @ai.hint pure
 */
export function retryDelayMs(attempt, retryAfter = null) {
    const header = Number(retryAfter);
    const fromHeader = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, 60_000) : 0;
    const backoff = Math.min(500 * 2 ** attempt + Math.random() * 250, 20_000);
    const delay = Math.max(fromHeader, backoff);
    return delay >= 3000 ? delay : Math.max(delay, 3000);
}

/**
 * Build the body of a request of the Responses API.
 *
 * The schema of the answer travels in one of two channels, and the caller says which:
 *
 * - `'tool'` — the schema is a function tool of its own, and the model **calls** it with
 *   the answer. A role that has other tools needs this channel: with a `text.format` rule
 *   in place the model answers straight away with the skeleton of the schema instead of
 *   working, and the tools are never called.
 * - `'format'` — the schema is the rule of the text of the answer (`text.format`), and the
 *   model answers with the text.
 * - `'auto'` — `'tool'` when the role has other tools, `'format'` otherwise.
 *
 * @param {{ model: string, instructions?: string|null, input?: object[], tools?: object[],
 *   schema?: object|null, schemaName?: string, schemaChannel?: 'auto'|'tool'|'format',
 *   effort?: string|null, summary?: string|null,
 *   maxOutputTokens?: number|null, store?: boolean }} request
 * @returns {object}
 * @exports
 * @ai.hint pure
 */
export function buildModelBody(request = {}) {
    const tools = Array.isArray(request.tools) ? request.tools.filter((tool) => tool && tool.name) : [];
    const schema = request.schema && typeof request.schema === 'object' ? request.schema : null;
    const schemaName = textOf(request.schemaName) || 'response';
    const asked = textOf(request.schemaChannel).trim().toLowerCase();
    // The channel of the schema: `tool` puts it in the tools of the request, `format` makes
    // it the rule of the text, and anything else picks the door that fits the role: a role
    // with other tools needs the schema to be a tool as well, or the model answers with the
    // skeleton of the schema instead of doing the work.
    const channel = asked === 'tool' || asked === 'format'
        ? asked
        : (tools.length ? 'tool' : 'format');
    return buildResponsesBody({
        model: textOf(request.model),
        instructions: textOf(request.instructions),
        input: Array.isArray(request.input) ? request.input : [],
        tools,
        schema,
        schemaName,
        schemaChannel: channel,
        strict: true,
        effort: request.effort ?? null,
        summary: request.summary ?? null,
        // The gateway switches of the model: the reasoning text of the answer and the strict
        // JSON schema. RouterAI names them `include_reasoning` and `structured_outputs`;
        // the host that does not know one drops it by name in the client of the package.
        includeReasoning: true,
        structuredOutputs: true,
        // The choice of the tools: the model is free to call the tools it has, and several
        // calls in one turn are allowed.
        toolChoice: tools.length ? 'auto' : null,
        parallelToolCalls: tools.length ? true : null,
        maxOutputTokens: Number.isInteger(request.maxOutputTokens) ? request.maxOutputTokens : null,
        store: request.store === true,
    });
}

/**
 * Send one request to the API and answer with the parsed result.
 * @param {{ baseURL: string, apiKey: string, body: object, timeoutMs?: number,
 *   signal?: AbortSignal|null, fetchImpl?: Function|null }} request
 * @returns {Promise<object>}
 * @exports
 * @ai.hint io
 */
export async function modelRequest({ baseURL, apiKey, body, timeoutMs = 0, signal = null, fetchImpl = null } = {}) {
    const url = `${textOf(baseURL).replace(/\/+$/, '')}/responses`;
    const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    timer?.unref?.();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
        const answer = await doFetch(url, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${textOf(apiKey)}`,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        const text = await answer.text();
        let parsed = null;
        try {
            parsed = text ? JSON.parse(text) : null;
        } catch {
            parsed = null;
        }
        if (!answer.ok) {
            const details = parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object'
                ? parsed.error
                : {};
            const detail = textOf(details.message) || textOf(parsed?.message) || text.slice(0, 400);
            throw new ModelError(`The model refused the request (${answer.status}): ${detail}`, {
                status: answer.status,
                retriable: RETRIABLE.has(answer.status),
                apiCode: details.code ?? null,
                param: details.param ?? null,
            });
        }
        if (!parsed) throw new ModelError('The model answered with something that is not JSON.', { retriable: false });
        return parseModelAnswer(parsed);
    } catch (error) {
        if (error instanceof ModelError) throw error;
        const aborted = error?.name === 'AbortError';
        throw new ModelError(aborted ? 'The request was aborted.' : (error?.message ?? String(error)), {
            retriable: !aborted,
        });
    } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * The client of the model of a sub-agent.
 *
 * The client retries what can be retried and gives up on what cannot: a refused request
 * stays refused, and the sub-agent has to know that the work is not done.
 *
 * @param {{ model?: string, baseURL?: string, apiKey?: string,
 *   backends?: Array<{ baseURL?: string, apiKey?: string }>, effort?: string|null,
 *   summary?: string|null, retries?: number, timeoutMs?: number, fetchImpl?: Function|null }} [config]
 * @returns {{ request: Function, config: object }}
 * @exports
 * @ai.hint io
 */
export function createModelClient(config = {}) {
    const settings = {
        model: textOf(config.model).trim(),
        baseURL: textOf(config.baseURL).trim(),
        apiKey: textOf(config.apiKey).trim(),
        effort: textOf(config.effort).trim() || null,
        summary: textOf(config.summary).trim() || null,
        retries: Math.max(0, intOf(config.retries, 2)),
        timeoutMs: Math.max(0, intOf(config.timeoutMs, 0)),
        fetchImpl: typeof config.fetchImpl === 'function' ? config.fetchImpl : null,
    };
    const chain = [];
    for (const item of Array.isArray(config.backends) ? config.backends : []) {
        const url = textOf(item?.baseURL).trim();
        if (!url || chain.some((entry) => entry.baseURL === url)) continue;
        chain.push({
            baseURL: url,
            apiKey: textOf(item?.apiKey).trim() || (url === settings.baseURL ? settings.apiKey : ''),
        });
    }
    if (settings.baseURL && !chain.some((entry) => entry.baseURL === settings.baseURL)) {
        chain.unshift({ baseURL: settings.baseURL, apiKey: settings.apiKey });
    }
    settings.backends = chain;
    const broke = new Set();
    return {
        config: settings,
        /**
         * Send the request and answer with the parsed result.
         *
         * Every backend of the chain is tried: a host that ran out of money is remembered for
         * the rest of this client and skipped, and the next available aggregator takes the
         * request. Within one host the model is also retried under its bare name.
         * @param {object} request the body of the request
         * @param {{ signal?: AbortSignal|null }} [options]
         * @returns {Promise<object>}
         */
        async request(request, options = {}) {
            let last = null;
            const requestedModel = textOf(request?.model).trim();
            const models = [requestedModel];
            if (requestedModel.includes('/')) {
                const bare = requestedModel.slice(requestedModel.indexOf('/') + 1);
                if (bare && !models.includes(bare)) models.push(bare);
            }
            const available = settings.backends.length
                ? settings.backends
                : [{ baseURL: settings.baseURL, apiKey: settings.apiKey }];
            for (const backend of available) {
                if (broke.has(backend.baseURL)) continue;
                let modelAt = 0;
                let body = request;
                let attempt = 0;
                for (;;) {
                    try {
                        return await modelRequest({
                            baseURL: backend.baseURL,
                            apiKey: backend.apiKey,
                            body,
                            timeoutMs: settings.timeoutMs,
                            signal: options.signal ?? null,
                            fetchImpl: settings.fetchImpl,
                        });
                    } catch (error) {
                        last = error;
                        if (error?.name === 'AbortError' || error?.code === 'ABORTED'
                            || options.signal?.aborted || /aborted/i.test(String(error?.message ?? ''))) throw error;
                        // A host may know the model only under its bare name (`gpt-6.1-terra`
                        // instead of `openai/gpt-6.1-terra`): the other name is tried before the
                        // host is left behind.
                        if (isModelRefusal(error) && modelAt + 1 < models.length) {
                            modelAt += 1;
                            body = { ...request, model: models[modelAt] };
                            attempt = 0;
                            continue;
                        }
                        if (outOfCredit(error)) {
                            broke.add(backend.baseURL);
                            break;
                        }
                        if (isModelRefusal(error)) break;
                        if (!error?.retriable || attempt >= settings.retries) break;
                        attempt += 1;
                        await sleep(retryDelayMs(attempt - 1));
                    }
                }
            }
            throw last ?? new ModelError('No model backend with balance is available.', { retriable: false });
        },
    };
}

export { textPart, imagePart };
