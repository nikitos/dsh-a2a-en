/**
 * Durable task storage for the inbound half: one `a2a` domain over the routed
 * storage backend (the deployment picks the medium, normally SQLite). Records
 * are serialized JSON so the domain tables stay plain kv rows; the domain
 * SCHEMA_VERSION guards format evolution. A memory store keeps unit tests and
 * minimal embeddings free of a backend.
 * @module dsh-a2a/server/store
 */
import { z } from 'zod';
import { defineDomain, domainTable, } from '@deepseek-ai/dsh-storage-domain';
import { Role, TaskState } from "../protocol.js";
import { appendTrace } from "./trace.js";
/** JSON-encoded record schema shared by every `a2a` table. */
const json = z.string();
/** The `a2a` storage domain: JSON-encoded records, one table per record kind. */
export const a2aDomainSpec = defineDomain({
    name: 'a2a',
    version: 1,
    tables: {
        tasks: domainTable(json),
        contexts: domainTable(json),
        agents: domainTable(json),
        identity: domainTable(json),
        inbound_servers: domainTable(json),
        outbound_servers: domainTable(json),
    },
});
/**
 * Serialize/deserialize helpers for the domain tables. Plain JSON round-trip
 * with shape assertions; `decodeRecord` returns undefined on any mismatch.
 */
export function encodeRecord(value) {
    return JSON.stringify(value);
}
export function decodeRecord(raw) {
    try {
        return JSON.parse(raw);
    }
    catch {
        return undefined;
    }
}
/**
 * Open the `a2a` domain on the mounted storage-domain facility and expose
 * its tables. The caller owns the returned handle and closes it on teardown.
 */
export async function openDomain(domain) {
    const handle = await domain.open(a2aDomainSpec);
    return new A2aDomain(handle);
}
/** A2a domain facade: typed JSON tables over the routed backend. */
export class A2aDomain {
    handle;
    constructor(handle) {
        this.handle = handle;
    }
    get tasks() {
        return this.handle.table('tasks');
    }
    get contexts() {
        return this.handle.table('contexts');
    }
    get agents() {
        return this.handle.table('agents');
    }
    get identity() {
        return this.handle.table('identity');
    }
    get inbound_servers() {
        return this.handle.table('inbound_servers');
    }
    get outbound_servers() {
        return this.handle.table('outbound_servers');
    }
    async close() {
        await this.handle.close();
    }
}
function now() {
    return new Date().toISOString();
}
function recordKey(taskId) {
    return `task:${taskId}`;
}
function contextKey(contextId) {
    return `ctx:${contextId}`;
}
/** In-memory TaskStore (unit tests, minimal embeddings). */
export class MemoryTaskStore {
    tasks = new Map();
    contexts = new Map();
    create(input) {
        const taskId = `a2a-${crypto.randomUUID()}`;
        const record = {
            taskId,
            contextId: input.contextId,
            skill: input.skill,
            state: TaskState.SUBMITTED,
            createdAt: now(),
            updatedAt: now(),
            sessionId: null,
            remotePeerId: input.remotePeerId,
            parts: input.parts,
            artifacts: [],
            executor: 'session',
            summary: null,
            ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
            ...(input.messageId !== undefined ? { messageIds: [input.messageId] } : {}),
            ...(input.message !== undefined ? { inputs: [asHistoryMessage(input.message, taskId, input.contextId)] } : {}),
        };
        this.tasks.set(record.taskId, record);
        return record;
    }
    get(taskId) {
        return this.tasks.get(taskId);
    }
    list() {
        return [...this.tasks.values()];
    }
    setState(taskId, state, message) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const error = message !== undefined
            ? { code: message.code, message: message.text }
            : state === TaskState.FAILED ? current.error : undefined;
        const next = { ...current, state, updatedAt: now() };
        if (error !== undefined)
            next.error = error;
        else
            delete next.error;
        this.tasks.set(taskId, next);
        return next;
    }
    appendArtifact(taskId, artifact) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = {
            ...current,
            updatedAt: now(),
            artifacts: appendArtifactRecord(current.artifacts, artifact),
        };
        this.tasks.set(taskId, next);
        return next;
    }
    async setContextSession(contextId, sessionId) {
        this.contexts.set(contextId, sessionId);
    }
    async getContextSession(contextId) {
        return this.contexts.get(contextId);
    }
    async close() { }
    setParts(taskId, parts) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, parts, updatedAt: now() };
        this.tasks.set(taskId, next);
        return next;
    }
    appendMessageId(taskId, messageId) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        if (current.messageIds?.includes(messageId) === true)
            return current;
        const next = { ...current, messageIds: [...(current.messageIds ?? []), messageId], updatedAt: now() };
        this.tasks.set(taskId, next);
        return next;
    }
    appendInput(taskId, message) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        if (message.messageId.length > 0 && current.inputs?.some((item) => item.messageId === message.messageId) === true)
            return current;
        const next = {
            ...current,
            inputs: [...(current.inputs ?? seedInputs(current)), asHistoryMessage(message, taskId, current.contextId)],
            updatedAt: now(),
        };
        this.tasks.set(taskId, next);
        return next;
    }
    setStatusText(taskId, text) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, updatedAt: now() };
        if (text === undefined || text.length === 0)
            delete next.statusText;
        else
            next.statusText = text;
        this.tasks.set(taskId, next);
        return next;
    }
    appendTrace(taskId, call) {
        const current = this.tasks.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, trace: appendTrace(current.trace, call), updatedAt: now() };
        this.tasks.set(taskId, next);
        return next;
    }
}
function appendArtifactRecord(artifacts, artifact) {
    const existing = artifacts.find((a) => a.artifactId === artifact.artifactId);
    if (existing) {
        return artifacts.map((a) => (a.artifactId === artifact.artifactId
            ? { ...a, parts: artifact.append === false ? artifact.parts : [...a.parts, ...artifact.parts] }
            : a));
    }
    return [...artifacts, { artifactId: artifact.artifactId, ...(artifact.name !== undefined ? { name: artifact.name } : {}), parts: artifact.parts }];
}
/** Domain-backed TaskStore (persistent; the composition path). */
export class DomainTaskStore {
    domain;
    // The real `KvTable.put` queues on the domain's write chain: durability
    // first, then the in-memory table updates. TaskStore's synchronous readers
    // must see their own writes immediately, so this store keeps the live view
    // in memory, seeds it from the domain's opened tables (already loaded from
    // the medium), updates it before each queued write, and never reads the
    // table back for its own writes.
    records = new Map();
    bindings = new Map();
    constructor(domain) {
        this.domain = domain;
        for (const [key, raw] of domain.tasks.entries()) {
            if (!key.startsWith('task:'))
                continue;
            const record = decodeRecord(raw);
            if (record !== undefined)
                this.records.set(record.taskId, record);
        }
        for (const [key, raw] of domain.contexts.entries()) {
            if (!key.startsWith('ctx:'))
                continue;
            const binding = decodeRecord(raw);
            if (binding !== undefined)
                this.bindings.set(key.slice('ctx:'.length), binding.sessionId);
        }
    }
    create(input) {
        const taskId = `a2a-${crypto.randomUUID()}`;
        const record = {
            taskId,
            contextId: input.contextId,
            skill: input.skill,
            state: TaskState.SUBMITTED,
            createdAt: now(),
            updatedAt: now(),
            sessionId: null,
            remotePeerId: input.remotePeerId,
            parts: input.parts,
            artifacts: [],
            executor: 'session',
            summary: null,
            ...(input.serverId !== undefined ? { serverId: input.serverId } : {}),
            ...(input.messageId !== undefined ? { messageIds: [input.messageId] } : {}),
            ...(input.message !== undefined ? { inputs: [asHistoryMessage(input.message, taskId, input.contextId)] } : {}),
        };
        this.records.set(record.taskId, record);
        // Persist eagerly; a failed write must fail the task, not silently lose it.
        void this.domain.tasks.put(recordKey(record.taskId), encodeRecord(record)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return record;
    }
    get(taskId) {
        return this.records.get(taskId);
    }
    list() {
        return [...this.records.values()];
    }
    setState(taskId, state, message) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = withState(current, state, message, now());
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    appendArtifact(taskId, artifact) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, updatedAt: now(), artifacts: appendArtifactRecord(current.artifacts, artifact) };
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    async setContextSession(contextId, sessionId) {
        const binding = { sessionId };
        this.bindings.set(contextId, sessionId);
        await this.domain.contexts.put(contextKey(contextId), encodeRecord(binding));
    }
    async getContextSession(contextId) {
        return this.bindings.get(contextId);
    }
    async close() { }
    setParts(taskId, parts) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, parts, updatedAt: now() };
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    appendMessageId(taskId, messageId) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        if (current.messageIds?.includes(messageId) === true)
            return current;
        const next = { ...current, messageIds: [...(current.messageIds ?? []), messageId], updatedAt: now() };
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    appendInput(taskId, message) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        if (message.messageId.length > 0 && current.inputs?.some((item) => item.messageId === message.messageId) === true)
            return current;
        const next = {
            ...current,
            inputs: [...(current.inputs ?? seedInputs(current)), asHistoryMessage(message, taskId, current.contextId)],
            updatedAt: now(),
        };
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    setStatusText(taskId, text) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, updatedAt: now() };
        if (text === undefined || text.length === 0)
            delete next.statusText;
        else
            next.statusText = text;
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
    appendTrace(taskId, call) {
        const current = this.records.get(taskId);
        if (current === undefined)
            throw new Error(`task ${taskId} not found`);
        const next = { ...current, trace: appendTrace(current.trace, call), updatedAt: now() };
        this.records.set(taskId, next);
        void this.domain.tasks.put(recordKey(taskId), encodeRecord(next)).catch((err) => {
            throw new Error(`a2a: task persistence failed: ${String(err)}`);
        });
        return next;
    }
}
/**
 * One inbound instance's view of the shared task store. Every access is
 * filtered by the instance's `serverId`; a task belonging to another instance is
 * indistinguishable from a missing task (the A2A spec requires task-not-found,
 * not a permission leak). Context bindings are namespaced too, so two instances
 * can reuse the same client-chosen contextId without sharing a DSH session.
 */
export class ScopedTaskStore {
    base;
    serverId;
    constructor(base, serverId) {
        this.base = base;
        this.serverId = serverId;
    }
    create(input) {
        return this.base.create({ ...input, serverId: this.serverId });
    }
    get(taskId) {
        const record = this.base.get(taskId);
        return record?.serverId === this.serverId ? record : undefined;
    }
    list() {
        return this.base.list().filter((record) => record.serverId === this.serverId);
    }
    setState(taskId, state, message) {
        this.require(taskId);
        return this.base.setState(taskId, state, message);
    }
    appendArtifact(taskId, artifact) {
        this.require(taskId);
        return this.base.appendArtifact(taskId, artifact);
    }
    setParts(taskId, parts) {
        this.require(taskId);
        return this.base.setParts(taskId, parts);
    }
    appendMessageId(taskId, messageId) {
        this.require(taskId);
        return this.base.appendMessageId(taskId, messageId);
    }
    appendInput(taskId, message) {
        this.require(taskId);
        return this.base.appendInput(taskId, message);
    }
    setStatusText(taskId, text) {
        this.require(taskId);
        return this.base.setStatusText(taskId, text);
    }
    appendTrace(taskId, call) {
        this.require(taskId);
        return this.base.appendTrace(taskId, call);
    }
    async setContextSession(contextId, sessionId) {
        await this.base.setContextSession(this.scopedContextId(contextId), sessionId);
    }
    async getContextSession(contextId) {
        return this.base.getContextSession(this.scopedContextId(contextId));
    }
    async close() {
        // The shared store is owned by the plugin fiber, not one instance.
    }
    scopedContextId(contextId) {
        return `${this.serverId}:${contextId}`;
    }
    require(taskId) {
        if (this.get(taskId) === undefined)
            throw new Error(`task ${taskId} not found`);
    }
}
function asHistoryMessage(message, taskId, contextId) {
    return {
        ...message,
        contextId,
        taskId,
        role: message.role === Role.AGENT ? Role.AGENT : Role.USER,
    };
}
/** Seed the visible input list for a record created before `inputs` existed. */
function seedInputs(record) {
    if (record.parts.length === 0)
        return [];
    return [{
            messageId: record.messageIds?.at(-1) ?? `a2a-input-${record.taskId}`,
            contextId: record.contextId,
            taskId: record.taskId,
            role: Role.USER,
            parts: record.parts,
        }];
}
function withState(current, state, message, timestamp) {
    const next = { ...current, state, updatedAt: timestamp };
    if (message !== undefined) {
        next.error = { code: message.code, message: message.text };
    }
    else if (state === TaskState.FAILED && current.error !== undefined) {
        next.error = current.error;
    }
    else {
        delete next.error;
    }
    return next;
}
//# sourceMappingURL=store.js.map