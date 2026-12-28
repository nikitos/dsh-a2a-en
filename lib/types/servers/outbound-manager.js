/**
 * Outbound server manager: owns every outbound A2A connection instance. Each
 * instance is one connected remote — its own AgentCard URL, auth env, timeout,
 * creator-declared name, and an optional agent-preset binding. Each live
 * instance is one `OutboundAgentRegistry` with an isolated per-instance agent
 * store; enabled instances map their remote skills to `a2a__<name>__<skill>`
 * model tools. The manager owns the full lifecycle (add/enable/disable/remove/
 * refresh) driven from the GUI and facade, persists each instance in the
 * `outbound_servers` domain table, and disposes every connection on teardown.
 *
 * The `preset` field names the agent preset this DSH would compose its local
 * hand-off session with when driving that remote. P0 connects skills to tools
 * and manages the connection; the hand-off session composition behind `preset`
 * is a documented extension point (the outbound tools currently call the
 * remote directly) and the value is persisted metadata surfaced to the GUI.
 * @module dsh-a2a/servers/outbound-manager
 */
import { OutboundAgentRegistry } from "../outbound/registry.js";
import { A2AClient } from "../outbound/calls.js";
/** An `AgentStore` bound to one outbound server instance's agents-table key. */
export class ServerAgentStore {
    table;
    key;
    constructor(table, key) {
        this.table = table;
        this.key = key;
    }
    list() {
        const raw = this.table.get(this.key);
        if (raw === undefined || raw === '')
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
        await this.table.put(this.key, JSON.stringify(records));
    }
}
/** Persisted-instance store over the outbound_servers table. */
export class DomainOutboundStore {
    table;
    static KEY(id) {
        return `out:${id}`;
    }
    constructor(table) {
        this.table = table;
    }
    list() {
        const out = [];
        const entries = this.table.entries;
        if (entries === undefined)
            return out;
        // Call through the table (method `this` stays bound); the real KvTable's
        // `entries()` reads instance state.
        for (const [key, raw] of entries.call(this.table)) {
            if (!key.startsWith('out:'))
                continue;
            const parsed = safeParse(raw);
            if (parsed !== undefined)
                out.push(parsed);
        }
        return out;
    }
    get(id) {
        const raw = this.table.get(DomainOutboundStore.KEY(id));
        return raw === undefined ? undefined : safeParse(raw);
    }
    async save(record) {
        await this.table.put(DomainOutboundStore.KEY(record.id), JSON.stringify(record));
    }
    async remove(id) {
        await this.table.put(DomainOutboundStore.KEY(id), '');
    }
}
function safeParse(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed.id !== 'string' || typeof parsed.name !== 'string' || typeof parsed.agentCardUrl !== 'string')
            return undefined;
        return parsed;
    }
    catch {
        return undefined;
    }
}
/** The managed env-var name backing one outbound instance's auth token. */
export function outboundAuthEnv(id) {
    return `A2A_OUTBOUND_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}
/** Manages the live set of outbound connection instances. */
export class OutboundServerManager {
    host;
    agentSink;
    records;
    newId;
    registries = new Map();
    timers = new Map();
    constructor(host, 
    /** Persistence sink for each instance's agent records (the `agents` table). */
    agentSink, 
    /** Persisted OutboundServerRecord store (the `outbound_servers` table). */
    records, 
    /** Allocate a fresh stable instance id. */
    newId) {
        this.host = host;
        this.agentSink = agentSink;
        this.records = records;
        this.newId = newId;
    }
    /** The host default connection timeout (what a minimal record falls back to). */
    get defaultTimeoutMs() {
        return this.host.defaultTimeoutMs;
    }
    agentKeyFor(id) {
        return `out:${id}`;
    }
    makeRegistry(record) {
        return new OutboundAgentRegistry({
            registrar: { register: (def) => this.host.registrar.register(def) },
            store: new ServerAgentStore(this.agentSink, this.agentKeyFor(record.id)),
            toolPrefix: 'a2a',
            defaultTimeoutMs: this.host.defaultTimeoutMs,
            tokenOf: (env) => this.host.tokenOf(env),
            onError: this.host.onError,
            serverId: record.id,
            ...(this.host.metrics !== undefined ? { metrics: this.host.metrics } : {}),
        });
    }
    /** Record → registry spec for connecting one instance. */
    toSpec(record) {
        return {
            name: record.name,
            agentCardUrl: record.agentCardUrl,
            ...(record.bearerTokenEnv !== undefined ? { bearerTokenEnv: record.bearerTokenEnv } : {}),
            enabled: record.enabled,
            timeoutMs: record.timeoutMs ?? this.host.defaultTimeoutMs,
            ...(record.disabledSkills !== undefined ? { disabledSkills: record.disabledSkills } : {}),
            ...(record.skillOverrides !== undefined ? { skillOverrides: record.skillOverrides } : {}),
        };
    }
    /** Boot every persisted enabled instance as a connected registry. */
    boot() {
        for (const record of this.records.list()) {
            try {
                const registry = this.makeRegistry(record);
                this.registries.set(record.id, registry);
                if (record.enabled) {
                    registry.loadAll();
                    this.schedule(record.id);
                }
            }
            catch (err) {
                this.host.onError(`[a2a:out:${record.id}] failed to boot: ${String(err.message)}`);
            }
        }
    }
    /** One view per live instance (enriched from its registry / record). */
    list() {
        return [...this.registries.keys()].map((id) => this.viewFor(id)).filter((v) => v !== undefined);
    }
    get(id) {
        const registry = this.registries.get(id);
        return registry === undefined ? undefined : { id, registry };
    }
    viewFor(id) {
        const registry = this.registries.get(id);
        const record = this.records.get(id);
        if (registry === undefined || record === undefined)
            return undefined;
        const agent = registry.list()[0];
        return {
            id,
            name: record.name,
            agentCardUrl: record.agentCardUrl,
            ...(record.preset !== undefined ? { preset: record.preset } : {}),
            enabled: agent?.enabled ?? record.enabled,
            timeoutMs: record.timeoutMs,
            state: agent?.state ?? 'disconnected',
            skillCount: agent?.skillCount ?? 0,
            toolCount: agent?.toolCount ?? 0,
            skills: agent?.skills ?? [],
            ...(agent?.agentVersion !== undefined ? { agentVersion: agent.agentVersion } : {}),
            ...(agent?.lastError !== undefined ? { lastError: agent.lastError } : {}),
            ...(record.lastCardAt !== undefined ? { lastCardAt: record.lastCardAt } : {}),
        };
    }
    /** Create, persist, and connect a new outbound instance. */
    async add(input) {
        const record = {
            id: input.id ?? this.newId(),
            name: input.name,
            agentCardUrl: input.agentCardUrl,
            ...(input.bearerTokenEnv !== undefined ? { bearerTokenEnv: input.bearerTokenEnv } : {}),
            ...(input.preset !== undefined ? { preset: input.preset } : {}),
            enabled: input.enabled ?? true,
            timeoutMs: input.timeoutMs ?? this.host.defaultTimeoutMs,
            ...(input.disabledSkills !== undefined ? { disabledSkills: [...input.disabledSkills] } : {}),
            ...(input.skillOverrides !== undefined ? { skillOverrides: { ...input.skillOverrides } } : {}),
        };
        if (this.registries.has(record.id))
            return { ok: false, message: `outbound server ${record.id} already exists` };
        const registry = this.makeRegistry(record);
        await this.records.save(record);
        this.registries.set(record.id, registry);
        if (record.enabled) {
            const result = await registry.add(this.toSpec(record));
            if (result.ok) {
                await this.records.save({ ...record, lastCardAt: new Date().toISOString() });
                this.schedule(record.id);
            }
            return result.ok ? { ...result, id: record.id } : result;
        }
        return { ok: true, message: `outbound server "${record.name}" added (disabled)`, id: record.id };
    }
    async setEnabled(id, enabled) {
        const registry = this.registries.get(id);
        if (registry === undefined)
            return { ok: false, message: `outbound server ${id} not found` };
        const view = registry.list()[0];
        const record = this.records.get(id);
        if (record !== undefined)
            await this.records.save({ ...record, enabled });
        if (view === undefined)
            return { ok: true, message: `outbound server ${id} marked ${enabled ? 'enabled' : 'disabled'}` };
        const result = await registry.setEnabled(view.id, enabled);
        if (result.ok)
            this.schedule(id);
        return result;
    }
    /** Read a remote AgentCard for the two-phase add preview (no state change). */
    async discover(agentCardUrl, bearerToken) {
        try {
            const client = await A2AClient.connect(agentCardUrl, {
                ...(bearerToken !== undefined && bearerToken.length > 0 ? { bearerToken } : {}),
                timeoutMs: this.host.defaultTimeoutMs,
            });
            const url = client.card.supportedInterfaces?.[0]?.url ?? agentCardUrl;
            return {
                ok: true,
                message: `discovered "${client.card.name}"`,
                preview: {
                    name: client.card.name,
                    ...(client.card.version !== undefined ? { version: client.card.version } : {}),
                    ...(client.card.description != null ? { description: client.card.description } : {}),
                    endpoint: url,
                    skills: (client.card.skills ?? []).map((s) => ({
                        id: s.id,
                        name: s.name,
                        ...(s.description != null ? { description: s.description } : {}),
                    })),
                },
            };
        }
        catch (err) {
            return { ok: false, message: `failed to discover ${agentCardUrl}: ${String(err.message)}` };
        }
    }
    /** Edit a live instance's name/preset/timeout (persist + rebuild if connected). */
    async update(id, patch) {
        const registry = this.registries.get(id);
        const stored = this.records.get(id);
        if (registry === undefined || stored === undefined)
            return { ok: false, message: `outbound server ${id} not found` };
        const next = {
            ...stored,
            name: patch.name ?? stored.name,
            ...(patch.preset !== undefined ? { preset: patch.preset } : {}),
            ...(patch.timeoutMs !== undefined ? { timeoutMs: patch.timeoutMs } : {}),
            ...(patch.disabledSkills !== undefined ? { disabledSkills: [...patch.disabledSkills] } : {}),
            ...(patch.skillOverrides !== undefined ? { skillOverrides: { ...patch.skillOverrides } } : {}),
        };
        try {
            await this.records.save(next);
            const rebuilt = this.makeRegistry(next);
            await registry.disposeAll();
            this.registries.set(id, rebuilt);
            if (next.enabled) {
                const result = await rebuilt.add(this.toSpec(next));
                if (!result.ok)
                    this.host.onError(`[a2a:out:${id}] update rebuild: ${result.message}`);
            }
            this.schedule(id);
            return { ok: true, message: `outbound server ${id} updated` };
        }
        catch (err) {
            return { ok: false, message: `failed to update outbound server: ${String(err.message)}` };
        }
    }
    async remove(id) {
        const registry = this.registries.get(id);
        if (registry === undefined)
            return { ok: false, message: `outbound server ${id} not found` };
        this.clearTimer(id);
        const view = registry.list()[0];
        if (view !== undefined)
            await registry.remove(view.id);
        await registry.disposeAll();
        this.registries.delete(id);
        await this.records.remove(id);
        return { ok: true, message: `outbound server ${id} removed` };
    }
    async refresh(id) {
        const registry = this.registries.get(id);
        if (registry === undefined)
            return { ok: false, message: `outbound server ${id} not found` };
        const view = registry.list()[0];
        if (view === undefined)
            return { ok: false, message: `outbound server ${id} has no connected agent` };
        const result = await registry.refresh(view.id);
        if (result.ok) {
            const record = this.records.get(id);
            if (record !== undefined)
                await this.records.save({ ...record, lastCardAt: new Date().toISOString() });
        }
        return result;
    }
    /**
     * Set (or clear) an outbound instance's bearer token: written to the
     * credentials service under this instance's managed env-var name, the record
     * stores only that name, and the connection is rebuilt so the new token
     * takes effect.
     */
    async setAuth(id, token) {
        const registry = this.registries.get(id);
        const record = this.records.get(id);
        if (registry === undefined || record === undefined)
            return { ok: false, message: `outbound server ${id} not found` };
        const credentials = this.host.credentials;
        const envName = outboundAuthEnv(id);
        try {
            let next;
            if (token === undefined || token.length === 0) {
                if (credentials !== undefined)
                    await credentials.unset(envName);
                const { bearerTokenEnv: _dropped, ...rest } = record;
                next = rest;
            }
            else {
                if (credentials === undefined) {
                    return { ok: false, message: 'credentials service not mounted; cannot store the token (set the env var externally instead)' };
                }
                await credentials.set(envName, token);
                next = { ...record, bearerTokenEnv: envName };
            }
            await this.records.save(next);
            const rebuilt = this.makeRegistry(next);
            await registry.disposeAll();
            this.registries.set(id, rebuilt);
            if (next.enabled) {
                const result = await rebuilt.add(this.toSpec(next));
                if (!result.ok)
                    this.host.onError(`[a2a:out:${id}] auth rebuild: ${result.message}`);
            }
            this.schedule(id);
            return { ok: true, message: `outbound server ${id} auth ${token ? 'set' : 'cleared'} (${envName})` };
        }
        catch (err) {
            return { ok: false, message: `failed to set outbound auth: ${String(err.message)}` };
        }
    }
    /** Start/refresh the automatic card-refresh timer for one instance. */
    schedule(id) {
        this.clearTimer(id);
        const interval = this.host.refreshIntervalMs ?? 0;
        if (interval <= 0)
            return;
        const record = this.records.get(id);
        if (record === undefined || !record.enabled)
            return;
        const timer = setInterval(() => {
            const current = this.records.get(id);
            if (current === undefined || !current.enabled) {
                this.clearTimer(id);
                return;
            }
            void this.refresh(id).then((result) => {
                if (!result.ok)
                    this.host.onError(`[a2a:out:${id}] scheduled refresh: ${result.message}`);
            }).catch((err) => {
                this.host.onError(`[a2a:out:${id}] scheduled refresh failed: ${String(err)}`);
            });
        }, interval);
        timer.unref?.();
        this.timers.set(id, timer);
    }
    clearTimer(id) {
        const timer = this.timers.get(id);
        if (timer !== undefined)
            clearInterval(timer);
        this.timers.delete(id);
    }
    async disposeAll() {
        for (const id of [...this.timers.keys()])
            this.clearTimer(id);
        for (const registry of this.registries.values())
            await registry.disposeAll();
        this.registries.clear();
    }
}
//# sourceMappingURL=outbound-manager.js.map