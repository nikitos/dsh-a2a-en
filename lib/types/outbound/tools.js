/**
 * Outbound half: register one remote agent's skills as model-facing tools on
 * `ctx.tools`. Tool names are `a2a__<agent>__<skill>` normalized to the DSH
 * function-name contract (≤64 chars, collision hash), mirroring the naming
 * rule of dsh-mcp-client. An agent advertising zero skills registers nothing.
 * Each tool propagates the caller's abort signal, streams the remote turn when
 * the remote supports it, and exposes an optional taskId so an interrupted
 * remote task can be continued.
 * @module dsh-a2a/outbound/tools
 */
import { Role, partsToText } from "../protocol.js";
import { A2AError } from "./calls.js";
import { TRACE_EXTENSION_URI } from "../server/trace.js";
function normalizeToolName(raw) {
    const norm = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
    if (norm.length > 0 && /^[A-Za-z0-9_-]+$/.test(norm))
        return norm;
    let hash = 0;
    for (let i = 0; i < raw.length; i++)
        hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
    return `_${hash.toString(16)}`;
}
/** Register one tool per advertised skill; empty skills register nothing. */
export function registerAgentTools(registrar, opts) {
    const prefix = opts.toolPrefix ?? 'a2a';
    const disabled = new Set(opts.disabledSkills ?? []);
    const skills = (opts.client.card.skills ?? []).filter((skill) => !disabled.has(skill.id));
    const out = [];
    for (const skill of skills) {
        const override = opts.skillOverrides?.[skill.id];
        const raw = `${prefix}__${opts.agentName}__${skill.id}`;
        const name = normalizeToolName(raw);
        let toolName = name;
        if (out.some((t) => t.name === toolName)) {
            let hash = 0;
            for (let i = 0; i < raw.length; i++)
                hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
            toolName = `${name.slice(0, 56)}_${hash.toString(16)}`;
        }
        const dispose = registrar.register(makeTool(toolName, opts, skill, override));
        if (dispose)
            out.push({ name: toolName, dispose });
    }
    return out;
}
function makeTool(name, opts, skill, override) {
    const description = [
        override?.description ?? skill.description,
        ...(skill.examples?.length ? [`Examples: ${skill.examples.join(' | ')}`] : []),
    ].filter(Boolean).join('\n');
    return {
        name,
        description,
        parameters: {
            type: 'object',
            properties: {
                prompt: {
                    type: 'string',
                    description: 'The task or instruction to send to the remote agent.',
                },
                taskId: {
                    type: 'string',
                    description: 'Continue an existing interrupted remote task (use the id reported by a previous INPUT_REQUIRED/AUTH_REQUIRED result).',
                },
            },
            required: ['prompt'],
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: String(value) }],
        },
        async execute(args, exec) {
            const contextId = opts.contextFor(exec.agent?.id);
            const message = {
                messageId: crypto.randomUUID(),
                role: Role.USER,
                ...(args.taskId !== undefined && args.taskId.length > 0
                    ? { taskId: args.taskId }
                    : { contextId }),
                parts: [{ text: args.prompt }],
            };
            const started = Date.now();
            try {
                const task = await opts.client.sendMessage(message, {
                    ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
                    stream: true,
                    onEvent: (_frame) => { },
                });
                opts.metrics?.recordOutbound(opts.serverId, skill.id, true, Date.now() - started);
                return textOf(task);
            }
            catch (err) {
                opts.metrics?.recordOutbound(opts.serverId, skill.id, false, Date.now() - started, err.message);
                throw err;
            }
        },
    };
}
/** Render a settled/interrupted task as tool text (INPUT_REQUIRED surfaced, not thrown). */
function textOf(task) {
    const output = taskOutputText(task);
    if (task.status.state === 'TASK_STATE_FAILED') {
        throw new A2AError(-32000, `Remote agent task failed: ${output || partsToText(task.status.message?.parts) || 'no detail'}`);
    }
    if (task.status.state === 'TASK_STATE_INPUT_REQUIRED' || task.status.state === 'TASK_STATE_AUTH_REQUIRED') {
        const ask = partsToText(task.status.message?.parts) || output || 'agent awaits input';
        return `[remote agent ${task.status.state} task=${task.id}] ${ask}`;
    }
    return output || '(remote agent returned no output)';
}
/**
 * Select model-facing output from a remote task. The designated `result`
 * artifact wins (structured `data` parts there are a legitimate result); any
 * other artifact contributes text parts only, so tool-call or diagnostic data
 * can never be spliced into the local tool result.
 */
export function taskOutputText(task) {
    const artifacts = task.artifacts ?? [];
    const visible = artifacts.filter((artifact) => artifact.metadata?.[TRACE_EXTENSION_URI] === undefined && artifact.artifactId !== 'dsh-a2a/trace');
    const result = visible.filter((artifact) => artifact.artifactId === 'result');
    if (result.length > 0) {
        return result.flatMap((artifact) => artifact.parts ?? []).map((part) => partsToText([part])).filter(Boolean).join('\n').trim();
    }
    return visible
        .flatMap((artifact) => artifact.parts ?? [])
        .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : ''))
        .filter((text) => text.length > 0)
        .join('\n')
        .trim();
}
//# sourceMappingURL=tools.js.map