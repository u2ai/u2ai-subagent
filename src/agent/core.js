/**
 * @file src/agent/core.js
 * @module agent/core
 * @purpose The cycle of a sub-agent: the model asks, the parent executes, the model answers.
 *
 *   The sub-agent runs its **own** cycle of the model: it has its own conversation, its
 *   own instructions and its own budget of turns. What it does not have is its own set of
 *   tools — the tools of the parent execute the calls of the sub-agent, so the files are
 *   written by the same code, with the same rights and the same rules, as the files of the
 *   parent.
 *
 *   The cycle is a round trip over three parties:
 *
 *   1. The sub-agent sends the request of the model: the instructions of the role it
 *      inherited, the goal of the work, and the conversation so far.
 *   2. The model answers with text and with calls of the tools. The sub-agent hands the
 *      calls to the parent and waits for their answers.
 *   3. The parent answers with the results of the tools, and the cycle goes on until the
 *      model gives the final answer or the budget of the turns is over.
 *
 *   A sub-agent that ends without the final answer says so in its report: the goal is
 *   not reached, and the parent learns it from the report and not from the silence.
 *
 * @depends config/spec, config/profiles, agent/gate, agent/tools, openai/client, shared/utils
 * @usedBy server/interface
 * @exports runSubAgent, subAgentTurn, subAgentInstructions
 * @ai.tags subagent, agent, loop
 * @ai.hint io
 */

import { normalizeSpec, specBudget, specFiles, specGoal, specMemory, specModel, specOutput, specRights, specRole, specTexts, specTools } from '../config/spec.js';
import { maxOutputFor, writeBudgetFor } from '../config/profiles.js';
import { FLAG_CANCEL, readSharedBlock } from '@u2ai/shared/shared';
import { buildModelBody, createModelClient } from '../openai/client.js';
import { codeModeToolSpec, codeModeInstruction, CODE_MODE_TOOL } from '@u2ai/shared/agent-code-mode';
import { toolSpecOf } from './tools.js';
import { schemaProblems } from './schemas.js';
import { dataOfNamespaces, roleContractOf, toolRegistry } from '../config/namespaces.js';
import { parseData } from '@u2ai/shared/formats';
import { encodeForModel } from '@u2ai/shared/model-format';
import { openMemory } from './memory.js';
import { textPart } from '../openai/parser.js';
import { MAX_ASSET_BYTES, assetPart, scrubDataUrls } from '@u2ai/shared/data-urls';
import { textOf } from '../shared/utils.js';
import { VISION_INSTRUCTIONS } from '@u2ai/shared/vision';
import { BACK_REQUEST_LIMIT, runBackRequest } from './back-request.js';
import {
    WRITE_READY_NAME,
    WRITE_READY_TOOL,
    backRequestAnswer,
    backRequestOf,
    contentOf,
    estimateOf,
    gateAnswer,
    gateInstruction,
    hasActionTools,
    isReadOnlyTool,
    isWriteTool,
} from './gate.js';

/**
 * The write tools that name the path of the file they write.
 *
 * `delete_file` and `make_dir` are writes too, but there is no text of them to keep:
 * the memory holds the text of the files, not the fact of their absence.
 */
const WRITE_TOOLS_WITH_PATH = Object.freeze(new Set(['write_file', 'replace_text', 'patch_file']));

/**
 * The path of the file that a write call writes.
 *
 * `write_file` names the path in `path`, `replace_text` and `patch_file` name it in
 * `path` too. A call that names no path writes nothing the memory could keep.
 *
 * @param {object} call the call of the model
 * @returns {string} the path of the file, relative to the project, or an empty string
 * @exports
 * @ai.hint pure
 */
export function pathOfWrite(call = {}) {
    const name = String(call?.name ?? '').trim();
    if (!WRITE_TOOLS_WITH_PATH.has(name)) return '';
    const rel = textOf(call?.arguments?.path).trim();
    if (!rel) return '';
    return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * The instructions of a sub-agent: the role it inherited, plus the goal of the work.
 *
 * The instructions of the role come from the parent: the sub-agent has no role of its own
 * and does not write one. The parent writes them down in the spec, and the sub-agent
 * speaks them as they are.
 *
 * The rule of the write gate is appended when the sub-agent has a tool that writes: the
 * gate is part of the contract of the work, and the sub-agent has to know it before it
 * spends its first turn.
 *
 * @param {object} spec the spec of the sub-agent
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function subAgentInstructions(spec) {
    const blocks = [];
    // The texts of the hand-over: from the shared memory, when the parent gave a buffer,
    // or from the spec itself.
    const texts = specTexts(spec);
    const inherited = texts.instructions.trim();
    if (inherited) blocks.push(inherited);
    const shared = texts.notes.trim();
    if (shared) blocks.push(shared);
    // The role of the spec may be an **executor**: the contract of the role — the
    // instructions and the schema of the answer — lives in the namespace of the system it
    // belongs to. The instructions of the contract are spoken by the sub-agent as they
    // are: the role of the system is the voice of the model.
    const contract = roleContractOf(spec, specRole(spec));
    if (contract?.instructions) blocks.push(contract.instructions);
    // The data of the namespaces: the texts the systems share — the notes, the maps, the
    // contracts of the house.
    for (const item of dataOfNamespaces(spec)) {
        if (item.text.trim()) blocks.push(item.text);
    }
    if (specOutput(spec).writeGate && hasActionTools(specTools(spec), toolRegistry(spec))) {
        blocks.push(gateInstruction());
    }
    // Code Mode: the model of the sub-agent may write a program instead of calling the
    // tools one by one. The note tells it how the program works — the tools it may call,
    // the file system in the memory, the libraries — before it spends a turn on it.
    const tools = specTools(spec);
    if (tools.includes(CODE_MODE_TOOL)) {
        blocks.push(codeModeInstruction(tools.filter((name) => name !== CODE_MODE_TOOL)));
    }
    // The слова дома о картинках: без них модель считает data URL шумом и не смотрит на
    // картинку, которую уже приложили.
    blocks.push(VISION_INSTRUCTIONS);
    return blocks.join('\n\n');
}

/**
 * The first message of the conversation: the goal of the work and its reason.
 * @param {object} spec
 * @returns {string}
 * @exports
 * @ai.hint pure
 */
export function subAgentGoal(spec) {
    const goal = specGoal(spec);
    const reason = textOf(spec?.reason).trim();
    const files = specFiles(spec);
    const lines = [goal];
    if (reason) lines.push(`The reason: ${reason}`);
    if (files.length) lines.push(`The files of the work: ${files.join(', ')}.`);
    lines.push('You are a separate session: you do not see the conversation of the parent.');
    lines.push('Do the work with your tools and report what you did and what is on the disk.');
    return lines.filter(Boolean).join('\n\n');
}

/**
 * One turn of the cycle of the sub-agent.
 *
 * The turn asks the model and hands the calls of the tools to the parent. The parent
 * answers with the results, and they go into the conversation as the next turn.
 *
 * The tools of the turn depend on the gate: before the gate is open, only the read tools
 * and the gate itself are on the table. The budget of the turn depends on the same gate:
 * the inspection turn has the reduced one, the write turn has the budget the estimate
 * earned, and the answer turn has the full one — the answer is not the write.
 *
 * The schema of the answer follows the gate too: the turn of the inspection has no schema
 * on the table. A model that is offered the schema while it is still inspecting answers
 * the goal instead of doing it, and the work is never done.
 *
 * A call may be intercepted before it reaches the parent: the gate is a tool of the loop
 * and not a tool of the project, and the parent does not know it.
 *
 * @param {{ spec: object, client: object, items: object[], signal?: AbortSignal|null,
 *   onCall?: Function|null, onBytes?: Function|null, writeReady?: boolean,
 *   maxOutputTokens?: number|null, tools?: string[]|null, intercept?: Function|null,
 *   schema?: object|null, schemaName?: string|null }} request
 * @returns {Promise<{ answer: object, calls: object[], results: object[] }>}
 * @exports
 * @ai.hint io
 */
export async function subAgentTurn({
    spec,
    client,
    items,
    signal = null,
    onCall = null,
    onBytes = null,
    writeReady = false,
    maxOutputTokens = null,
    tools = null,
    intercept = null,
    schema = undefined,
    schemaName = null,
} = {}) {
    const body = buildModelBody({
        model: client?.config?.model,
        instructions: subAgentInstructions(spec),
        input: items,
        tools: (tools ?? specTools(spec)).map((name) => (
            // The gate has its own spec: the model has to know that it may name the
            // estimate of the write.
            name === WRITE_READY_NAME ? WRITE_READY_TOOL
                // Code Mode has its own spec too: the model writes a program, and it has
                // to know what the program may call and what it may not.
                : name === CODE_MODE_TOOL ? codeModeToolSpec()
                    // A tool of a namespace carries its own spec: the description and the
                    // schema of the arguments. A tool the house does not know keeps the
                    // blank spec — the parent runs it, and the parent knows it.
                    : toolSpecOf(spec, name)
        )),
        schema: schema === undefined ? (spec?.role?.schema ?? null) : schema,
        schemaName: schemaName ?? spec?.role?.schemaName ?? 'response',
        schemaChannel: spec?.role?.schemaChannel ?? 'auto',
        effort: client?.config?.effort ?? null,
        summary: client?.config?.summary ?? null,
        maxOutputTokens,
    });
    const answer = await client.request(body, { signal });
    const calls = Array.isArray(answer?.toolCalls) ? answer.toolCalls : [];
    const results = [];
    for (const call of calls) {
        // The call of the schema is **the answer**, not a tool of the project: the parent
        // never runs it. It goes into the conversation as it is, and the loop reads it as
        // the data of the role.
        if (schema && call.name === (schemaName ?? spec?.role?.schemaName ?? 'response')) {
            results.push({ call, output: '', handled: true, answer: true });
            continue;
        }
        // The gate answers for itself: it writes no file and starts no other role.
        const caught = typeof intercept === 'function' ? await intercept(call, { readyAtTurnStart: writeReady }) : null;
        if (caught && caught.handled === true) {
            results.push({ call, output: textOf(caught.output), handled: true });
            continue;
        }
        const output = await onCall?.(call);
        // The tool may answer with bytes as well as with text: a picture travels in its
        // own frame, and the text of the answer names it.
        const bytes = output?.bytes ?? null;
        if (bytes && typeof onBytes === 'function') {
            await onBytes(bytes, { name: output?.name ?? '', mime: output?.mime ?? '' });
        }
        // **The answer of a tool keeps its structure.** The tools of the house answer
        // with objects — the paths of the pictures, the model, the route — and the model
        // has to see the structure, not a flattened string. So the answer may carry its
        // data beside its text, and a plain text is read as data when it holds it.
        const answerOfTool = bytes
            ? textOf(output?.text)
            : toolTextOf(output);
        const dataOfTool = bytes
            ? null
            : dataOfAnswer(output, answerOfTool);
        results.push({
            call,
            output: answerOfTool,
            bytes: bytes ?? null,
            data: dataOfTool,
        });
    }
    return { answer, calls, results };
}

/**
 * The text of the answer of a tool, in the format that is most advantageous for the model.
 *
 * A string answer is passed as it is. An object answer is written in the format of its
 * shape — TOON on a uniform table, JSON5 on nested data, JSON otherwise — so the model
 * reads the structure without paying for the braces and quotes of JSON.
 * @param {unknown} output the answer of the tool
 * @returns {string}
 * @ai.hint pure
 */
function toolTextOf(output) {
    if (typeof output === 'string') return output;
    if (!output || typeof output !== 'object') return textOf(output);
    if (typeof output.text === 'string') return output.text;
    try {
        return encodeForModel(output).text;
    } catch {
        return textOf(output);
    }
}

/**
 * The data of the answer of a tool.
 *
 * The answer may come in three shapes:
 *
 * - `{ text, data }` — the tool names its own data: the answer is the text, and the data
 *   is the object beside it.
 * - a plain object — the answer is the object itself.
 * - a string — the answer is the text, and it may **hold** data: the JSON of the house is
 *   read out of it, and what is not data stays text.
 *
 * @param {unknown} output the answer of the tool
 * @param {string} text the text of the answer
 * @returns {object|null} the data of the answer, or null when there is none
 * @ai.hint pure
 */
function dataOfAnswer(output, text) {
    if (output && typeof output === 'object' && !Array.isArray(output)) {
        if (Object.hasOwn(output, 'data')) {
            const data = output.data;
            return data && typeof data === 'object' ? data : null;
        }
        // The answer is the object itself: it is the data of the tool.
        if (Object.keys(output).length) return output;
        return null;
    }
    const raw = String(text ?? '').trim();
    if (!raw) return null;
    const parsed = parseData(raw);
    if (!parsed.ok) return null;
    return parsed.value && typeof parsed.value === 'object' ? parsed.value : null;
}

/**
 * Run the cycle of a sub-agent to the end.
 *
 * The cycle ends in three ways: the model gives the final answer (the goal is reached
 * or the role refused it), the budget of the turns is over (the goal is not reached), or
 * the request failed (the sub-agent says why). Every way ends in a report.
 *
 * The economy of the cycle follows the gate: the inspection turn has the reduced budget,
 * the write turn has the budget the estimate of the model earned, and the answer turn
 * has the full one.
 *
 * @param {{ spec: object, client?: object, onCall?: Function|null, onBytes?: Function|null,
 *   onEvent?: Function|null, signal?: AbortSignal|null }} request
 * @returns {Promise<object>} the report of the sub-agent
 * @exports
 * @ai.hint io
 */
export async function runSubAgent({ spec: rawSpec, client: given = null, onCall = null, onBytes = null, onEvent = null, signal = null } = {}) {
    const spec = normalizeSpec(rawSpec);
    const budget = specBudget(spec);
    const rights = specRights(spec);
    const output = specOutput(spec);
    const emit = typeof onEvent === 'function' ? onEvent : () => {};
    const role = specRole(spec);
    const goal = specGoal(spec);

    if (!goal) {
        return {
            ok: false,
            role,
            name: textOf(spec.name),
            turns: 0,
            files: [],
            report: 'The sub-agent was given no goal.',
            error: 'no-goal',
            stopped: 'failed',
        };
    }
    if (!role) {
        return {
            ok: false,
            role,
            name: textOf(spec.name),
            turns: 0,
            files: [],
            report: 'The sub-agent was given no role to inherit.',
            error: 'no-role',
            stopped: 'failed',
        };
    }

    const client = given ?? createModelClient({
        model: specModel(spec).model,
        baseURL: specModel(spec).baseURL,
        apiKey: specModel(spec).apiKey,
        backends: specModel(spec).backends,
        effort: specModel(spec).effort,
        summary: specModel(spec).summary,
        retries: specModel(spec).retries,
        timeoutMs: specModel(spec).timeoutMs,
    });

    // The model of the turn: the model of the sub-agent. The cap of the turn is computed
    // from it, so the model is read once and kept.
    const model = client?.config?.model ?? specModel(spec).model;
    // The caps the parent knows: they win over the table of the package.
    const caps = output.models;
    // The gate: the sub-agent has one when it has a tool that acts and the parent did
    // not close it.
    const tools = specTools(spec);
    // The registry of the tools: the namespaces of the house say what their tools do, and
    // the base of the house keeps the behaviour of the tools nobody named.
    const registry = toolRegistry(spec);
    const gated = output.writeGate && hasActionTools(tools, registry);
    // **The contract of the role.** The role of the spec may be an *executor*: the schema
    // of the answer then lives in the namespace of the system it belongs to, and the
    // schema of the spec is only the one of the parent.
    const contract = roleContractOf(spec, specRole(spec));
    const schemaOfRole = contract?.schema ?? spec?.role?.schema ?? null;
    const schemaNameOfRole = contract?.schemaName ?? spec?.role?.schemaName ?? 'response';
    // The memory of the work: the files it made and the answer it gave. The parent names
    // the directory of the memory in the spec; без каталога память живёт только в
    // процессе, и работа, которую поставили на паузу, её не найдёт.
    const memorySpec = specMemory(spec);
    const memory = memorySpec.enabled ? openMemory({ root: memorySpec.dir }) : null;
    // The estimate of the size of the write that the model gave at the gate: it sizes the
    // budget of the write turn, and it is null when the model said nothing.
    let writeEstimate = null;
    // The budget of the write turn that the estimate earned.
    let writeBudget = null;
    // The gate is open when the model called it.
    let writeReady = false;
    // Сколько обратных запросов сделал суб-агент: их число ограничено.
    let backRequests = 0;
    // The phase of the work: `work` while the files of the goal are still to be written,
    // `answer` after the write. The answer is not the write: the turn of the answer keeps
    // the full cap, whatever the budget of the write was.
    let phase = 'work';
    // The answer of the role: the object of the schema, and the problems of it when the
    // answer does not fit. A broken answer is not accepted — it is named.
    let answerData = null;
    const answerProblems = [];
    // The data of the answers of the tools: the structure of what they answered, by the
    // name of the tool. The parent reads it instead of parsing the text again.
    const toolData = [];

    /**
     * The gate catches the calls of the loop before they reach the parent.
     *
     * The gate itself is a tool of the loop: it writes no file, and the parent does not
     * know it. A write that comes in the turn of the inspection is refused here, and the
     * model reads the refusal as the answer of the tool.
     *
     * The gate opens the **next** turn, not the current one: the turn of the gate is the
     * turn of the inspection, and its budget is the reduced one. A model that calls the
     * gate together with a write is told to write in the next turn.
     * @param {object} call the call of the model
     * @param {{ readyAtTurnStart: boolean }} state the state of the turn
     * @returns {Promise<{ handled: boolean, output: string }>}
     */
    const intercept = async (call, { readyAtTurnStart } = {}) => {
        if (!gated) return { handled: false, output: '' };
        if (call?.name === WRITE_READY_NAME) {
            if (!writeReady) {
                writeReady = true;
                // The estimate of the size of the write: the model may say how many output
                // tokens the write of the goal will take. A broken estimate and an estimate
                // that is not positive are no estimate: the write turn then gets the whole
                // budget.
                writeEstimate = estimateOf(call.arguments);
                writeBudget = writeBudgetFor(model, caps, output.maxOutputTokens, writeEstimate);
                emit({
                    type: 'status',
                    role,
                    name: textOf(spec.name),
                    turn: turns,
                    status: 'write_ready',
                    outputTokens: writeEstimate,
                    maxOutputTokens: writeBudget,
                });
            }
            // **Обратный запрос.** Модель назвала файл и то, что в нём должно быть, —
            // и тогда запись делает дом: узкий запрос модели, ответ кладётся на диск,
            // и текст файла не проходит через контекст суб-агента.
            const back = backRequestOf(call.arguments);
            if (back.wanted && backRequests < BACK_REQUEST_LIMIT) {
                backRequests += 1;
                const done = await runBackRequest({
                    client,
                    model,
                    effort: client?.config?.effort ?? null,
                    path: back.path,
                    prompt: back.prompt,
                    goal: textOf(spec.goal),
                    files: specFiles(spec),
                    budget: writeBudget,
                    signal,
                    // **Что там.** Родитель читает файл — сырым текстом: из него дом сам
                    // соберёт ответ модели и вклеит кусок на место.
                    read: async (rel) => await onCall?.({
                        name: 'read_for_patch',
                        arguments: { path: rel },
                    }),
                    write: async (rel, content) => {
                        const answer = await onCall?.({
                            name: 'write_file',
                            arguments: { path: rel, content },
                        });
                        return typeof answer === 'string' ? answer : '';
                    },
                });
                emit({
                    type: 'status',
                    role,
                    name: textOf(spec.name),
                    turn: turns,
                    status: done.ok ? 'back_request' : 'back_request_failed',
                    path: done.path,
                    bytes: done.bytes,
                });
                if (done.ok) {
                    // The file is on the disk: the work of the sub-agent is done for it.
                    const rel = done.path;
                    const text = done.content;
                    if (rel && text) await memory?.put?.(rel, text);
                    written.push(`The file ${rel} is written by the back request.`);
                    phase = 'answer';
                }
                return { handled: true, output: `${gateAnswer(writeBudget, writeEstimate)} ${backRequestAnswer(done)}` };
            }
            return { handled: true, output: gateAnswer(writeBudget, writeEstimate) };
        }
        // A write in the turn of the inspection is refused: the gate opens the next turn.
        if (!readyAtTurnStart && isWriteTool(call?.name, registry)) {
            return {
                handled: true,
                output: writeReady
                    ? 'The write gate is open, but this turn was the turn of the inspection and its budget '
                        + 'is the reduced one. Write the file in the next turn: every file of the goal may be '
                        + 'written there, several calls in one turn.'
                    : 'The tool was not run: the write gate is closed. Call `write_ready` first — alone '
                        + 'or together with your reads — and write the files in the next turn, where the '
                        + 'writing budget is.',
            };
        }
        return { handled: false, output: '' };
    };

    const items = [{ role: 'user', content: [textPart(subAgentGoal(spec)), ...(spec?.context?.parts ?? [])] }];
    const written = [];
    let turns = 0;
    let stopped = 'working';
    let answer = null;
    let error = null;

    try {
        // The flag of cancellation lives in the shared memory, when the parent gave a
        // buffer: the parent sets it with an atomic store, and the thread sees it here
        // without a message round trip.
        const shared = spec?.shared instanceof SharedArrayBuffer
            ? readSharedBlock(spec.shared, spec?.sharedRegions)
            : null;
        while (turns < budget.maxTurns) {
            if (signal?.aborted) {
                stopped = 'aborted';
                break;
            }
            if (shared?.cancelled()) {
                // The parent asked the sub-agent to stop: it winds down and still reports
                // what it did.
                stopped = 'aborted';
                break;
            }
            turns += 1;
            emit({ type: 'status', role, name: textOf(spec.name), turn: turns, status: 'working' });
            // The budget of the turn follows **what the turn does**, not the gate:
            //
            //   - the inspection (the gate is closed) reads — the reduced budget;
            //   - the write (the work is not done) writes — the budget the estimate earned;
            //   - the answer reports — the full cap.
            //
            // The write window is **not held open**: the gate opens the tools and they
            // stay on the table, and a turn that only reads between them used to cost as
            // much as a write.
            const writing = writeReady && gated && phase === 'work';
            const maxOutputTokens = writing
                ? writeBudgetFor(model, caps, output.maxOutputTokens, writeEstimate)
                : maxOutputFor(model, caps, output.maxOutputTokens, { readOnly: gated && !writeReady });
            // The tools of the turn: the read tools and the gate before it is open, the
            // whole set of the tools after.
            const turnTools = gated && !writeReady
                ? [...tools.filter((name) => isReadOnlyTool(name, registry)), WRITE_READY_NAME]
                : tools;
            const turn = await subAgentTurn({
                spec,
                client,
                items,
                signal,
                onCall,
                onBytes,
                writeReady,
                maxOutputTokens,
                tools: turnTools,
                intercept,
                // The schema of the answer waits for the work: the turn of the inspection
                // has no schema on the table, so the model inspects instead of answering.
                schema: gated && !writeReady ? null : schemaOfRole,
                schemaName: schemaNameOfRole,
            });
            answer = turn.answer;
            // **The answer of the schema.** It comes in one of two channels: the model
            // **calls** the schema as a tool, or it answers with the **text** of the answer
            // and the schema is the rule of that text. The answer of the role is the object
            // of the schema — and it is checked, because a broken answer that looks like a
            // good one is the worst kind of broken answer.
            const schema = gated && !writeReady ? null : schemaOfRole;
            const schemaName = schemaNameOfRole;
            // The call of the schema is **the answer**, not a tool of the project: the
            // parent never runs it, and it never reaches the tools of the turn.
            const answerCall = schema ? turn.calls.find((call) => call.name === schemaName) : null;
            if (schema) {
                const fromText = answerCall ? null : parseData(textOf(turn.answer?.text));
                const data = answerCall ? (answerCall.arguments ?? null) : (fromText?.ok ? fromText.value : null);
                if (data && typeof data === 'object' && !Array.isArray(data)) {
                    const problems = schemaProblems(data, schema);
                    if (problems.length) {
                        answerProblems.length = 0;
                        answerProblems.push(...problems);
                    } else {
                        answerData = data;
                        answerProblems.length = 0;
                    }
                } else if (data !== null && data !== undefined) {
                    answerProblems.length = 0;
                    answerProblems.push('$: the answer of the schema is not an object');
                } else {
                    answerProblems.length = 0;
                    answerProblems.push('$: the model did not answer with the schema');
                }
            }
            for (const result of turn.results) {
                const call = result.call;
                const answerOfTool = textOf(result.output);
                const callId = call.apiCallId ?? call.callId ?? call.id ?? `${call.name}-${written.length}`;
                // The call of the schema is the answer of the role: it goes into the
                // conversation as it is, and it carries no output of a tool.
                if (result.answer) {
                    items.push({
                        type: 'function_call',
                        call_id: callId,
                        name: call.name,
                        arguments: JSON.stringify(call.arguments ?? {}),
                    });
                    items.push({ type: 'function_call_output', call_id: callId, output: '' });
                    continue;
                }
                items.push({
                    type: 'function_call',
                    call_id: callId,
                    name: call.name,
                    arguments: JSON.stringify(call.arguments ?? {}),
                });
                // **A data URL in the answer of the tool is cut out of the text**: the
                // payload goes into the request as what it is — a picture, a file, a text
                // — and the text keeps a short note. The model sees the same thing, and
                // the text does not carry a wall of base64.
                const scrubbed = scrubDataUrls(answerOfTool, { maxAssetBytes: MAX_ASSET_BYTES });
                items.push({ type: 'function_call_output', call_id: callId, output: scrubbed.text });
                const assets = scrubbed.assets.map((asset) => assetPart(asset)).filter(Boolean);
                if (assets.length) {
                    items.push({
                        role: 'user',
                        content: [
                            textPart('The data of the answer above is attached here: it travels as itself, not as text.'),
                            ...assets,
                        ],
                    });
                }
                // The answer of a tool of the project goes into the log of the work; the
                // answer of the gate is the budget, and the report carries it.
                if (!result.handled && answerOfTool && written.length < 200) written.push(answerOfTool);
                // **The data of the answer of the tool** goes into the report: the parent
                // reads the structure of the answer and not only its text — the paths of
                // the pictures, the model that served them, the route it took.
                if (!result.handled && result.data) {
                    toolData.push({ tool: call.name, data: result.data });
                }
                // A write is done: the turns after it are the turns of the answer, and the
                // answer keeps the full cap.
                if (!result.handled && isWriteTool(call.name, registry)) phase = 'answer';
                // The file the sub-agent wrote goes into the memory of the work: the work
                // that was cut before the answer reached the parent still owns the file,
                // and a continued work finds it there.
                if (!result.handled && isWriteTool(call.name, registry)) {
                    const rel = pathOfWrite(call);
                    const text = textOf(call.arguments?.content ?? '');
                    if (rel && text) await memory?.put?.(rel, text);
                }
            }
            if (turn.calls.length) {
                emit({
                    type: 'status',
                    role,
                    name: textOf(spec.name),
                    turn: turns,
                    status: 'tools',
                    tools: turn.calls.map((call) => call.name),
                });
                // The call of the schema is the answer of the role: the work is over, and
                // the turn ends here even though the model called a tool.
                if (answerCall) {
                    stopped = 'completed';
                    break;
                }
                continue;
            }
            // The model answered with text and without a call of a tool: the turn is over.
            stopped = 'completed';
            break;
        }
    } catch (cause) {
        error = cause?.message ?? String(cause);
        stopped = 'failed';
    }

    if (turns >= budget.maxTurns && stopped === 'working') stopped = 'out-of-turns';
    const report = textOf(answer?.text).trim()
        || (stopped === 'failed' ? `The sub-agent stopped: ${error}` : 'The sub-agent gave no answer.');
    const files = specFiles(spec);
    const ok = stopped === 'completed' && !error;
    // The answer of the work goes into the memory: работа, которую продолжили, не
    // платит за ответ, который у неё уже есть.
    if (memory) {
        await memory.answer(goal, {
            role,
            goal,
            report,
            files,
            ok,
            stopped,
            at: new Date().toISOString(),
        }).catch(() => {});
    }
    emit({
        type: 'status',
        role,
        name: textOf(spec.name),
        turn: turns,
        status: stopped,
        files,
    });

    return {
        ok,
        role,
        name: textOf(spec.name),
        turns,
        files,
        report,
        error,
        stopped,
        rights: { cwd: rights.cwd, write: rights.write },
        // **The answer of the role**: the object of the schema and the problems of it.
        // A role that answered with a broken object says so here — the parent sees the
        // reason and not only the text.
        data: answerData,
        problems: answerProblems,
        // The data of the answers of the tools: the structure of what they answered.
        tools: toolData,
        // The economy of the work: the estimate the model gave at the gate and the budget
        // it earned. The parent reads them to see what the sub-agent spent and why.
        output: {
            estimate: writeEstimate,
            budget: writeBudget,
            cap: maxOutputFor(model, caps, output.maxOutputTokens),
        },
    };
}
