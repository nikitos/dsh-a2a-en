/**
 * Shared agent machinery for the inbound executors: one DSH agent session per
 * A2A context (create, or resume a persisted one), serialized turns, and
 * optional agent-preset composition so a spawned session actually carries
 * tools. Adapted from the createDshAgentExecutor pattern pioneered by
 * dsh-a2a (MIT).
 * @module dsh-a2a/server/exec/agent-runtime
 */
import { previewArguments } from "../trace.js";
/** An error raised when a turn is canceled by its caller. */
export class AgentTurnCanceled extends Error {
    constructor() {
        super('a2a: turn canceled');
        this.name = 'AgentTurnCanceled';
    }
}
/**
 * Per-context session pool: one live DSH agent per A2A contextId, created or
 * resumed through the registry, turns serialized per context, every session
 * disposeable on teardown.
 */
export class ContextSessionPool {
    agents;
    opts;
    handles = new Map();
    openings = new Map();
    /** Per-context promise chain: a turn waits for the previous turn to settle. */
    tails = new Map();
    constructor(agents, opts) {
        this.agents = agents;
        this.opts = opts;
    }
    /** Session id derived from the A2A context id and instance namespace (stable across restarts). */
    static sessionIdFor(contextId, namespace) {
        return namespace !== undefined && namespace.length > 0 ? `a2a-${namespace}-${contextId}` : `a2a-${contextId}`;
    }
    /** Get or open the live agent for a context; errors propagate. */
    async agentFor(contextId) {
        const justOpened = !this.handles.has(contextId) && !this.openings.has(contextId);
        const handle = await this.openHandle(contextId);
        return {
            agent: handle.agent,
            sessionId: ContextSessionPool.sessionIdFor(contextId, this.opts.sessionNamespace),
            justOpened,
        };
    }
    /** Open (or resume) the live handle with a per-context single-flight guard. */
    async openHandle(contextId) {
        const existing = this.handles.get(contextId);
        if (existing !== undefined)
            return existing;
        const opening = this.openings.get(contextId);
        if (opening !== undefined)
            return opening;
        const promise = this.openHandleUncached(contextId);
        this.openings.set(contextId, promise);
        try {
            const handle = await promise;
            this.handles.set(contextId, handle);
            return handle;
        }
        finally {
            if (this.openings.get(contextId) === promise)
                this.openings.delete(contextId);
        }
    }
    async openHandleUncached(contextId) {
        const sessionId = ContextSessionPool.sessionIdFor(contextId, this.opts.sessionNamespace);
        // Host UI may have already resumed the session as a live agent: borrow it directly, do not create/resume
        // (otherwise you will hit "already owned by an active write handle").
        const live = this.agents.get?.(sessionId);
        if (live !== undefined)
            return { agent: live, dispose: async () => { } };
        const agentOptions = this.opts.resolveAgentOptions?.();
        const withModel = agentOptions ? { agentOptions } : {};
        const presets = this.opts.agentPresets;
        let presetId;
        let setup;
        if (presets !== undefined) {
            const wanted = this.opts.presetId?.() ?? undefined;
            presetId = (wanted !== undefined ? await presets.resolve(wanted) : await presets.resolve()).id;
            setup = async (agentCtx) => {
                await presets.mount(agentCtx, presetId);
            };
        }
        const meta = presetId
            ? { cwd: this.opts.cwd, agentPreset: presetId }
            : { cwd: this.opts.cwd };
        const createOptions = {
            sessionId,
            meta,
            ...withModel,
            ...(setup ? { setup } : {}),
        };
        let handle;
        try {
            handle = await this.agents.create(createOptions);
        }
        catch (err) {
            if (/already (has|owns|exists)|persisted/i.test(err.message)) {
                handle = await this.agents.resume({ resumeSessionId: sessionId, ...withModel, ...(setup ? { setup } : {}) });
            }
            else {
                throw err;
            }
        }
        await this.attachWorkspace(sessionId);
        return handle;
    }
    /** Best-effort workspace attach: a failure here must never fail an already-created session. */
    async attachWorkspace(sessionId) {
        const registry = this.opts.workspaceRegistry;
        if (registry === undefined)
            return;
        try {
            const workspace = (await registry.resolveByPath(this.opts.cwd)) ?? (await registry.create(this.opts.cwd));
            await workspace.attachSession(sessionId);
        }
        catch (err) {
            this.opts.onWorkspaceAttachError?.(err);
        }
    }
    /** True while this pool holds a live handle for the context. */
    has(contextId) {
        return this.handles.has(contextId);
    }
    /** The live context's derived conversation, or an empty list when not open. */
    messages(contextId) {
        return this.handles.get(contextId)?.agent.session.deriveMessages() ?? [];
    }
    /**
     * Convert A2A parts into durable prompt content. Text and data parts become
     * text; raw image/file parts are admitted through the attachment store so the
     * DSH session receives real attachments rather than URL placeholders.
     */
    async contentBlocks(parts) {
        if (parts.length === 0)
            return [];
        const attachments = this.opts.attachments;
        const admission = [];
        const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
        for (const part of parts) {
            if ('text' in part && typeof part.text === 'string') {
                admission.push({ type: 'text', text: part.text });
                continue;
            }
            if ('data' in part && part.data !== undefined) {
                admission.push({ type: 'text', text: JSON.stringify(part.data) });
                continue;
            }
            if ('raw' in part && typeof part.raw === 'string') {
                if (attachments !== undefined) {
                    if (part.mediaType !== undefined && imageTypes.has(part.mediaType)) {
                        admission.push({
                            type: 'image',
                            data: part.raw,
                            mediaType: part.mediaType,
                            ...(part.filename !== undefined ? { name: part.filename } : {}),
                        });
                        continue;
                    }
                    try {
                        const ref = await attachments.admitEncodedFile({
                            data: part.raw,
                            ...(part.filename !== undefined ? { name: part.filename } : {}),
                        });
                        admission.push({ type: 'file', attachment: ref });
                        continue;
                    }
                    catch {
                        // Fall through to the textual placeholder for an unadmittable file.
                    }
                }
                admission.push({ type: 'text', text: filePlaceholder(part) });
                continue;
            }
            if ('url' in part && typeof part.url === 'string') {
                admission.push({ type: 'text', text: part.url });
                continue;
            }
            if ('filename' in part)
                admission.push({ type: 'text', text: filePlaceholder(part) });
        }
        if (attachments === undefined)
            return admission.map((part) => part.type === 'text' ? { type: 'text', text: part.text } : { type: 'text', text: '[attachment unavailable]' });
        try {
            return [...await attachments.admitPromptContent(admission)];
        }
        catch {
            // A refused attachment must not silently disappear; keep a readable
            // placeholder so the agent can explain what the caller sent.
            return admission.map((part) => part.type === 'text'
                ? { type: 'text', text: part.text }
                : { type: 'text', text: part.type === 'image' ? `[image ${part.name ?? part.mediaType} rejected]` : '[file attachment rejected]' });
        }
    }
    /**
     * Dispose ONE context's session (the caller aborts its active tasks first).
     * Removes the handle and its serialization tail, disposes the handle, and
     * lets a non-cooperative in-flight turn drain in the background. Returns
     * whether a handle was held.
     *
     * Close is an in-memory resource release, NOT a conversation tombstone: the
     * A2A protocol has no "closed context" notion, so the next task on the same
     * contextId simply re-opens a fresh handle through `agentFor` (and the host
     * agent runtime may or may not resume persisted history — host behavior).
     */
    async disposeContext(contextId) {
        const handle = this.handles.get(contextId);
        if (handle === undefined)
            return false;
        this.handles.delete(contextId);
        const tail = this.tails.get(contextId);
        this.tails.delete(contextId);
        // Disposing the handle is the cancellation signal for the host runtime.
        // Do not block the control path on a tail whose executor ignores abort:
        // the task has already been settled by its AbortController, and the turn
        // drains (or is torn down by the handle) in the background.
        await Promise.allSettled([handle.dispose()]);
        if (tail !== undefined)
            void tail.catch(() => { });
        return true;
    }
    /**
     * Run one turn on a context's session, serialized behind the previous turn.
     * The return value is this turn's assistant text, not the agent's global last
     * assistant message; errors and cancellations are surfaced to the caller.
     */
    async runTurn(contextId, prompt, signal, options = {}) {
        const previous = this.tails.get(contextId) ?? Promise.resolve();
        const run = previous.catch(() => { }).then(() => this.runTurnExclusive(contextId, prompt, signal, options));
        const tail = run.then(() => { }, () => { });
        this.tails.set(contextId, tail);
        try {
            return await run;
        }
        finally {
            if (this.tails.get(contextId) === tail)
                this.tails.delete(contextId);
        }
    }
    async runTurnExclusive(contextId, prompt, signal, options) {
        const { agent, sessionId, justOpened } = await this.agentFor(contextId);
        const promptText = typeof prompt === 'string' ? prompt : partsToText(prompt);
        const content = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : await this.contentBlocks(prompt);
        const onAbort = () => agent.cancel('a2a-canceled');
        if (signal.aborted)
            onAbort();
        else
            signal.addEventListener('abort', onAbort, { once: true });
        let failure;
        const disposers = [];
        const listen = (name, listener) => {
            try {
                const dispose = agent.ctx?.on(name, listener);
                if (typeof dispose === 'function')
                    disposers.push(dispose);
            }
            catch {
                // Notification support is optional in minimal harnesses.
            }
        };
        listen('agent/error', (payload) => {
            const value = payload;
            if (value.agent !== undefined && value.agent !== agent)
                return;
            failure = value.error;
        });
        listen('agent/assistant-stream', (payload) => {
            const value = payload;
            if (value.agent !== undefined && value.agent !== agent)
                return;
            const frame = value.frame;
            if (frame?.type !== 'chunk')
                return;
            const chunk = frame.chunk;
            if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
                options.onEvent?.({ type: 'text-delta', text: chunk.text });
            }
        });
        // Trace is metadata-only: observe tool lifecycle, never the result content.
        const openCalls = new Map();
        const emitTrace = (call) => options.onTrace?.(call);
        if (options.onTrace !== undefined) {
            listen('session/event', (...args) => {
                const [session, event] = args;
                if (session?.id !== undefined && session.id !== sessionId)
                    return;
                if (event === undefined)
                    return;
                const at = typeof event.time === 'number' ? event.time : Date.now();
                if (event.type === 'tool/call') {
                    const data = event.data;
                    const callId = typeof data?.callId === 'string' ? data.callId : '';
                    if (callId.length === 0)
                        return;
                    const tool = typeof data?.name === 'string' && data.name.length > 0 ? data.name : 'tool';
                    const argsPreview = previewArguments(data?.arguments);
                    openCalls.set(callId, { tool, startedAt: at });
                    emitTrace({
                        callId,
                        tool,
                        phase: 'start',
                        status: 'running',
                        ...(argsPreview !== undefined ? { argsPreview } : {}),
                        timestamp: new Date(at).toISOString(),
                    });
                    return;
                }
                if (event.type === 'tool/result') {
                    const data = event.data;
                    const callId = typeof data?.message?.toolCallId === 'string' ? data.message.toolCallId : '';
                    if (callId.length === 0)
                        return;
                    const started = openCalls.get(callId);
                    openCalls.delete(callId);
                    const tool = started?.tool ?? 'tool';
                    const durationMs = started === undefined ? undefined : Math.max(0, at - started.startedAt);
                    emitTrace({
                        callId,
                        tool,
                        phase: 'end',
                        status: data?.message?.isError === true ? 'error' : 'ok',
                        ...(durationMs !== undefined ? { durationMs } : {}),
                        timestamp: new Date(at).toISOString(),
                    });
                }
            });
        }
        const baseline = agent.session.deriveMessages().length;
        const userMessage = {
            id: crypto.randomUUID(),
            role: 'user',
            content,
            // A producer-owned source kind: the v4 session codec refuses the
            // retired shared `plugin` wrapper (SessionFormatError), which left the
            // inbound turn with no durable message. `a2a` is this plugin's own kind.
            source: { kind: 'a2a' },
        };
        try {
            agent.send(userMessage, 'next-turn', true);
            if (justOpened) {
                try {
                    await this.opts.onSessionOpened?.({ sessionId, contextId, firstPrompt: promptText, session: agent.session });
                }
                catch {
                    // Cosmetic naming must never fail the task.
                }
            }
            await agent.whenIdle();
            if (failure !== undefined)
                throw toError(failure);
            const messages = agent.session.deriveMessages().slice(baseline);
            const reply = lastAssistantText(messages);
            if (signal.aborted && reply.length === 0)
                throw new AgentTurnCanceled();
            return reply;
        }
        finally {
            for (const [callId, started] of openCalls) {
                emitTrace({
                    callId,
                    tool: started.tool,
                    phase: 'end',
                    status: 'unknown',
                    durationMs: Math.max(0, Date.now() - started.startedAt),
                    timestamp: new Date().toISOString(),
                });
            }
            openCalls.clear();
            for (const dispose of disposers.splice(0)) {
                try {
                    dispose();
                }
                catch { /* listener already gone */ }
            }
        }
    }
    /** Dispose every live per-context session (called on plugin unload). */
    async disposeAll() {
        const live = [...this.handles.values()];
        const openings = [...this.openings.values()];
        const pending = [...this.tails.values()];
        this.handles.clear();
        this.openings.clear();
        this.tails.clear();
        await Promise.allSettled(openings);
        await Promise.allSettled(live.map((h) => h.dispose()));
        for (const tail of pending)
            void tail.catch(() => { });
    }
}
/** Read the last assistant message's text off a derived-history slice. */
function lastAssistantText(history) {
    for (let i = history.length - 1; i >= 0; i--) {
        const message = history[i];
        if (message === undefined)
            continue;
        if (message.role === 'assistant') {
            return message.content
                .filter((b) => b.type === 'text')
                .map((b) => (typeof b.text === 'string' ? b.text : ''))
                .filter(Boolean)
                .join('\n')
                .trim();
        }
    }
    return '';
}
/** Text rendering of A2A parts for titles and text-only fallbacks. */
function partsToText(parts) {
    return parts.map((part) => {
        if ('text' in part && typeof part.text === 'string')
            return part.text;
        if ('data' in part && part.data !== undefined)
            return JSON.stringify(part.data);
        if ('url' in part && typeof part.url === 'string')
            return part.url;
        if ('filename' in part)
            return filePlaceholder(part);
        return '';
    }).filter(Boolean).join('\n');
}
function filePlaceholder(part) {
    return `[file ${part.filename ?? part.mediaType ?? 'binary'}]`;
}
function toError(value) {
    return value instanceof Error ? value : new Error(String(value));
}
/**
 * Probe for a readable service method via the reflection layer WITHOUT taking
 * an inject dependency (optional services). Returns undefined when the service
 * is absent or the method missing.
 */
export function probeService(ctx, name, method) {
    const usable = (svc) => svc !== undefined && svc !== null && typeof svc[method] === 'function';
    try {
        const reflect = ctx.reflect;
        const strict = reflect?.get(name, true);
        if (usable(strict))
            return strict;
        // A provider whose async Service.init is still loading (credentials-local
        // watches its file) is already constructed and provided but not yet ACTIVE;
        // strict lookups hide it, non-strict resolution still returns the instance.
        const pending = reflect?.get(name, false);
        if (usable(pending))
            return pending;
    }
    catch {
        // reflection unavailable or resolution threw — try the plain context accessor below
    }
    try {
        // Optional host services (credentials, skills, attachments) are not in
        // this plugin's inject list; strict reflection can miss them. The plain
        // accessor still resolves an inherited/global service.
        const plain = ctx.get?.(name);
        if (usable(plain))
            return plain;
    }
    catch {
        // absent
    }
    return undefined;
}
//# sourceMappingURL=agent-runtime.js.map