/**
 * Outbound agent registry: the persisted list of connected remote agents,
 * their connection state, and the tool-registration disposers for each live
 * connection. Loaded at boot, mutations persist through the agent store.
 * @module dsh-a2a/client/registry
 */
import { A2AClient } from "./calls.js";
import { registerAgentTools } from "./tools.js";
/** In-memory agent store (tests and minimal embeddings). */
export class MemoryAgentStore {
    records = [];
    constructor(initial = []) {
        this.records = [...initial];
    }
    list() {
        return [...this.records];
    }
    async save(records) {
        this.records = [...records];
    }
}
/** Domain-backed agent store: one JSON array under the `agents` table key. */
export class DomainAgentStore {
    table;
    static KEY = 'records';
    constructor(table) {
        this.table = table;
    }
    list() {
        const raw = this.table.get(DomainAgentStore.KEY);
        if (raw === undefined)
            return [];
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        }
        catch {
            return [];
        }
    }
    async save(records) {
        await this.table.put(DomainAgentStore.KEY, JSON.stringify(records));
    }
}
/** A list of remote agents, each with live tool registrations when enabled. */
export class OutboundAgentRegistry {
    opts;
    live = new Map();
    views = new Map();
    seedRecords;
    constructor(opts) {
        this.opts = opts;
    }
    /** Load persisted records and connect every enabled agent (background). */
    loadAll() {
        const records = this.opts.store.list();
        this.seedRecords = records;
        for (const record of records) {
            if (record.enabled)
                void this.connectRecord(record).catch((err) => {
                    this.opts.onError?.(`[a2a] failed to connect "${record.name}": ${err.message}`);
                });
        }
    }
    /**
     * Seed configured agents that the persisted store does not know yet. The
     * store is the runtime state: an existing record (enabled or disabled,
     * present or removed) keeps its state — a disabled agent stays
     * disconnected and a removed one is not resurrected. Only specs with a name
     * absent from the store (and not already live this boot) connect and
     * persist.
     * @param specs - declared agents from the profile config.
     */
    async seed(specs) {
        const known = new Set(this.opts.store.list().map((r) => r.name));
        for (const connection of this.live.values())
            known.add(connection.record.name);
        for (const spec of specs) {
            if (known.has(spec.name))
                continue;
            const result = await this.add(spec);
            if (result.ok)
                known.add(spec.name);
            else
                this.opts.onError?.(`[a2a] seed agent "${spec.name}": ${result.message}`);
        }
    }
    list() {
        return [...this.views.values()];
    }
    /** Add and connect an agent, persisting the record on success. */
    async add(spec) {
        const record = {
            id: `agent-${crypto.randomUUID()}`,
            name: spec.name,
            agentCardUrl: spec.agentCardUrl,
            ...(spec.bearerTokenEnv ? { bearerTokenEnv: spec.bearerTokenEnv } : {}),
            enabled: spec.enabled ?? true,
            timeoutMs: spec.timeoutMs ?? this.opts.defaultTimeoutMs ?? 60_000,
            lastCardAt: null,
            ...(spec.disabledSkills !== undefined ? { disabledSkills: [...spec.disabledSkills] } : {}),
            ...(spec.skillOverrides !== undefined ? { skillOverrides: { ...spec.skillOverrides } } : {}),
        };
        try {
            await this.connectRecord(record);
        }
        catch (err) {
            this.views.set(record.id, {
                id: record.id,
                name: record.name,
                agentCardUrl: record.agentCardUrl,
                enabled: record.enabled,
                state: 'failed',
                skillCount: 0,
                toolCount: 0,
                skills: [],
                lastError: err.message,
            });
            return { ok: false, message: `failed to connect to ${record.agentCardUrl}: ${err.message}` };
        }
        this.persist(this.live.get(record.id)?.record ?? record);
        return { ok: true, message: `agent "${record.name}" connected` };
    }
    async remove(id) {
        const live = this.live.get(id);
        const view = this.views.get(id);
        if (live === undefined && view === undefined)
            return { ok: false, message: `agent ${id} not found` };
        for (const disposer of live?.disposers ?? [])
            disposer.dispose();
        this.live.delete(id);
        this.views.delete(id);
        await this.persistAll();
        return { ok: true, message: `agent ${id} removed` };
    }
    async setEnabled(id, enabled) {
        const live = this.live.get(id);
        const view = this.views.get(id);
        if (live === undefined && view === undefined)
            return { ok: false, message: `agent ${id} not found` };
        if (enabled && live === undefined) {
            const record = this.findRecord(id);
            if (record === undefined)
                return { ok: false, message: `agent ${id} has no persisted record` };
            try {
                await this.connectRecord(record);
            }
            catch (err) {
                return { ok: false, message: `failed to connect: ${err.message}` };
            }
            await this.persistAll();
            return { ok: true, message: `agent ${id} enabled` };
        }
        if (!enabled && live !== undefined) {
            for (const disposer of live.disposers)
                disposer.dispose();
            this.live.delete(id);
            const current = this.views.get(id);
            if (current !== undefined) {
                this.views.set(id, {
                    ...current,
                    enabled: false,
                    state: 'disconnected',
                    toolCount: 0,
                    skillCount: 0,
                    skills: current.skills.map((skill) => ({ ...skill, enabled: false })),
                });
            }
            await this.persistAll();
            return { ok: true, message: `agent ${id} disabled` };
        }
        return { ok: true, message: `agent ${id} already ${enabled ? 'enabled' : 'disabled'}` };
    }
    async refresh(id) {
        const record = this.findRecord(id) ?? this.live.get(id)?.record;
        if (record === undefined)
            return { ok: false, message: `agent ${id} not found` };
        const live = this.live.get(id);
        for (const disposer of live?.disposers ?? [])
            disposer.dispose();
        this.live.delete(id);
        try {
            await this.connectRecord(record);
        }
        catch (err) {
            const current = this.views.get(id);
            if (current !== undefined) {
                this.views.set(id, {
                    ...current,
                    state: 'failed',
                    skillCount: 0,
                    toolCount: 0,
                    skills: [],
                    lastError: err.message,
                });
            }
            return { ok: false, message: `refresh failed: ${err.message}` };
        }
        await this.persistAll();
        return { ok: true, message: `agent "${record.name}" reconnected` };
    }
    async disposeAll() {
        for (const connection of this.live.values()) {
            for (const disposer of connection.disposers)
                disposer.dispose();
        }
        this.live.clear();
        this.views.clear();
    }
    async connectRecord(record) {
        const token = await this.opts.tokenOf(record.bearerTokenEnv);
        const client = await A2AClient.connect(record.agentCardUrl, {
            ...(token ? { bearerToken: token } : {}),
            timeoutMs: record.timeoutMs,
        });
        const contextByAgent = new Map();
        const fallback = `a2a-out-${crypto.randomUUID()}`;
        const contextFor = (agentId) => {
            const key = agentId ?? '\0fallback';
            const existing = contextByAgent.get(key);
            if (existing !== undefined)
                return existing;
            const id = agentId ? `a2a-out-${crypto.randomUUID()}` : fallback;
            contextByAgent.set(key, id);
            return id;
        };
        const disposers = registerAgentTools(this.opts.registrar, {
            agentName: record.name,
            client,
            ...(this.opts.toolPrefix !== undefined ? { toolPrefix: this.opts.toolPrefix } : {}),
            contextFor,
            ...(record.disabledSkills !== undefined ? { disabledSkills: record.disabledSkills } : {}),
            ...(record.skillOverrides !== undefined ? { skillOverrides: record.skillOverrides } : {}),
            ...(this.opts.serverId !== undefined ? { serverId: this.opts.serverId } : {}),
            ...(this.opts.metrics !== undefined ? { metrics: this.opts.metrics } : {}),
        });
        const disabled = new Set(record.disabledSkills ?? []);
        const skills = (client.card.skills ?? []).map((skill) => {
            const override = record.skillOverrides?.[skill.id];
            const description = override?.description ?? skill.description ?? undefined;
            return {
                id: skill.id,
                name: override?.name ?? skill.name,
                ...(description !== undefined ? { description } : {}),
                enabled: !disabled.has(skill.id),
            };
        });
        const updated = { ...record, lastCardAt: new Date().toISOString() };
        const skillCount = skills.filter((skill) => skill.enabled).length;
        this.live.set(updated.id, { record: updated, client, disposers, skillCount, skills });
        this.views.set(updated.id, {
            id: updated.id,
            name: updated.name,
            agentCardUrl: updated.agentCardUrl,
            enabled: updated.enabled,
            state: 'connected',
            skillCount,
            toolCount: disposers.length,
            skills,
            ...(client.card.version !== undefined ? { agentVersion: client.card.version } : {}),
        });
        // Refresh lastCardAt durably; a failed write must not fail this connection.
        try {
            const next = [...this.opts.store.list().filter((r) => r.id !== updated.id), updated];
            await this.opts.store.save(next);
        }
        catch (err) {
            this.opts.onError?.(`[a2a] failed to persist agent card timestamp: ${String(err)}`);
        }
    }
    findRecord(id) {
        const current = () => this.opts.store.list().find((r) => r.id === id);
        return current() ?? this.seedRecords?.find((r) => r.id === id);
    }
    persist(record) {
        const next = [...this.opts.store.list().filter((r) => r.id !== record.id), record];
        void this.opts.store.save(next).catch((err) => {
            this.opts.onError?.(`[a2a] failed to persist agent list: ${String(err)}`);
        });
    }
    async persistAll() {
        const liveRecords = [...this.live.values()].map((c) => c.record);
        const liveIds = new Set(liveRecords.map((r) => r.id));
        // Non-live known records (disabled agents) keep the store record with the
        // view's up-to-date enabled flag; removed agents (gone from live AND
        // views) are dropped so a restart does not resurrect them.
        const kept = this.opts.store.list()
            .filter((r) => !liveIds.has(r.id) && this.views.has(r.id))
            .map((r) => {
            const view = this.views.get(r.id);
            return view === undefined ? r : { ...r, enabled: view.enabled };
        });
        await this.opts.store.save([...kept, ...liveRecords]);
    }
}
//# sourceMappingURL=registry.js.map