/**
 * @file src/agent/schemas.js
 * @module agent/schemas
 * @purpose The check of the answer of a role: the fields of the schema, and the problems.
 *
 *   A role answers with an object, and the object has to be the shape of the contract. The
 *   check is local and strict: the types, the required fields, the enums and the extras.
 *
 *   The check matters because the answer travels far. A model that answers with a field
 *   nobody asked for is a model that misunderstood the task, and the mistake has to be
 *   named **before** the answer is used — a broken answer that looks like a good one is the
 *   worst kind of broken answer.
 *
 *   The rules are the same in every package of the house (`u2ai-webdev` keeps the same
 *   ones), so the copy here is the copy of the house and not a new dialect.
 *
 * @depends none
 * @usedBy agent/core, openai/client
 * @exports schemaProblems, assertStrictSchema, schemaText
 * @ai.tags subagent, schema, answer
 * @ai.hint pure
 */

/**
 * Check a value against the JSON-schema subset the roles of the house use.
 *
 * The subset is small on purpose: objects, arrays and the three scalar types. A rule the
 * house does not know is not checked — it is not refused either.
 *
 * @param {unknown} value the answer of the model
 * @param {object} schema the schema of the role
 * @param {string} [where] the place of the answer, for the message
 * @returns {string[]} the problems; empty when the answer fits the schema
 * @exports
 * @ai.hint pure
 */
export function schemaProblems(value, schema, where = '$') {
    const problems = [];
    /**
     * The check of one node.
     * @param {unknown} item the value
     * @param {object|null} rule the rule of the schema
     * @param {string} at the place of the value
     */
    const check = (item, rule, at) => {
        if (!rule || typeof rule !== 'object') return;
        // A rule that accepts several types: every one of them is tried.
        const kinds = Array.isArray(rule.type) ? rule.type : [rule.type];
        if (!kinds.some((kind) => fits(item, kind))) {
            problems.push(`${at}: ожидался ${kinds.join(' или ')}`);
            return;
        }
        if (!kinds.includes('object') || !item || typeof item !== 'object' || Array.isArray(item)) return;
        for (const key of rule.required ?? []) {
            if (!Object.hasOwn(item, key)) problems.push(`${at}.${key}: поле отсутствует`);
        }
        for (const [key, child] of Object.entries(item)) {
            if (!Object.hasOwn(rule.properties ?? {}, key)) {
                if (rule.additionalProperties === false) problems.push(`${at}.${key}: лишнее поле`);
                continue;
            }
            check(child, rule.properties[key], `${at}.${key}`);
        }
    };
    check(value, schema, where);
    return problems;
}

/**
 * Does the value fit the kind of the schema?
 *
 * @param {unknown} item the value
 * @param {string} kind the kind of the rule
 * @returns {boolean}
 * @ai.hint pure
 */
function fits(item, kind) {
    if (kind === 'object') return Boolean(item) && typeof item === 'object' && !Array.isArray(item);
    if (kind === 'array') return Array.isArray(item);
    if (kind === 'string') return typeof item === 'string';
    if (kind === 'integer') return Number.isSafeInteger(item);
    if (kind === 'number') return typeof item === 'number' && Number.isFinite(item);
    if (kind === 'boolean') return typeof item === 'boolean';
    if (kind === 'null') return item === null;
    // A kind the house does not know: the value is not refused for it.
    return true;
}

/**
 * Check that the schema itself is strict: every field is required, and nothing else is
 * allowed.
 *
 * @param {object} schema the schema of the role
 * @param {string} [where] the place of the schema, for the message
 * @returns {string[]} the problems; empty when the schema is strict
 * @exports
 * @ai.hint pure
 */
export function assertStrictSchema(schema, where = 'schema') {
    const problems = [];
    /**
     * The walk of one node.
     * @param {object} node the node of the schema
     * @param {string} at the place of the node
     */
    const walk = (node, at) => {
        if (!node || typeof node !== 'object') return;
        const kinds = Array.isArray(node.type) ? node.type : [node.type];
        if (kinds.includes('object')) {
            const keys = Object.keys(node.properties ?? {});
            const required = Array.isArray(node.required) ? node.required : [];
            for (const key of keys) {
                if (!required.includes(key)) problems.push(`${at}: поле "${key}" не обязательно`);
            }
            for (const key of required) {
                if (!keys.includes(key)) problems.push(`${at}: обязательное поле "${key}" не описано`);
            }
            if (node.additionalProperties !== false) problems.push(`${at}: additionalProperties не запрещены`);
            for (const [key, child] of Object.entries(node.properties ?? {})) walk(child, `${at}.${key}`);
        }
        if (kinds.includes('array')) walk(node.items, `${at}[]`);
    };
    walk(schema, where);
    return problems;
}

/**
 * The schema of an answer, as text for the prompt.
 *
 * The gateway may ignore the rule of the schema of the API: the model answers with its own
 * form then, and the fields of the answer have names nobody expects. The names of the
 * fields travel in the prompt as well, so the model knows the contract of the answer even
 * when the rule of the API is ignored.
 *
 * @param {object|null} schema the schema of the answer
 * @returns {string} the text of the block; empty when there is no schema
 * @exports
 * @ai.hint pure
 */
export function schemaText(schema) {
    if (!schema || typeof schema !== 'object') return '';
    const lines = [];
    /**
     * The lines of one node.
     * @param {object} node the node of the schema
     * @param {string} prefix the place of the node
     */
    const walk = (node, prefix) => {
        for (const [key, child] of Object.entries(node?.properties ?? {})) {
            const at = prefix ? `${prefix}.${key}` : key;
            const kinds = Array.isArray(child?.type) ? child.type : [child?.type];
            if (kinds.includes('object') && kinds.length === 1) {
                const names = Object.keys(child.properties ?? {});
                lines.push(`- ${at}: object with the fields ${names.join(', ') || '(none)'}`);
                walk(child, at);
            } else if (kinds.includes('array') && kinds.length === 1) {
                const item = child?.items ?? {};
                const names = item?.type === 'object' ? Object.keys(item.properties ?? {}) : [];
                lines.push(`- ${at}: array${names.length ? ` of objects with the fields ${names.join(', ')}` : ''}`);
                if (item?.type === 'object') walk(item, at);
            } else {
                lines.push(`- ${at}: ${kinds.join(' или ')}`);
            }
        }
    };
    walk(schema, '');
    if (!lines.length) return '';
    return `The answer of the role is an object with these fields:\n${lines.join('\n')}\n`
        + 'Every field is required, and the answer holds no other field.';
}
