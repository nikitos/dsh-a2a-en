/**
 * Inbound server manager: owns every inbound A2A server instance. Each
 * instance binds one concrete agent preset (its session pool is composed from
 * that preset) and serves its own endpoint and AgentCard route. Instances are
 * persisted in the `inbound_servers` domain table and assembled on boot; the
 * manager owns route registration and the full lifecycle
 * (add/enable/disable/update/remove) driven from the GUI and facade, and
 * disposes every instance's environment on teardown.
 *
 * Skill declaration is DERIVED, never typed: "the preset decides its skills;
 * everything is a plugin." An instance's AgentCard skills are the
 * model-invocable entries of its preset's skill directory — the preset's
 * standing scope key (`agentPresets.standingKeyFor`) plus
 * `ctx.skills.list({ scope })` — resolved automatically at add/update/boot
 * and cached on the live instance; the creator types no skill text. A missing
 * skills service or standing mount falls back to a built-in `chat` skill so
 * minimal compositions stay exercisable.
 * @module dsh-a2a/servers/inbound-manager
 */
import { buildCard } from "../server/card.js";
import { A2AServer } from "../server/a2a-server.js";
import { A2aRoutes } from "../server/routes.js";
import { ContextSessionPool, probeService } from "../server/exec/agent-runtime.js";
import { createSessionExecutor } from "../server/exec/session.js";
import { createSubagentExecutor } from "../server/exec/subagent.js";
import { ExecutorSet } from "../server/executor.js";
import { LiveInboundRegistry } from "../server/inbound-registry.js";
import { ContextSessionRegistry } from "../server/session-registry.js";
import { ScopedTaskStore } from "../server/store.js";
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { readWorkspaceManifest, workspaceInstanceId } from "./manifest.js";
function refuseExecutor(reason) {
    return {
        name: 'refuse',
        async execute() {
            throw new Error(`a2a: ${reason}; refusing inbound task`);
        },
    };
}
/** Built-in fallback skill when no skills service / standing mount exists. */
export function chatFallbackSkills() {
    return [{ id: 'chat', name: 'chat', description: 'Conversational assistance over a DSH agent session.', tags: ['chat'] }];
}
/**
 * Derive an instance's AgentCard skills from its preset's skill directory.
 *
 * `agentPresets.standingKeyFor(preset)` yields the preset's standing scope
 * key (no agent required); `ctx.skills.list({ scope })` returns the catalogue
 * that preset agent actually sees (its layer + the deployment global). Only
 * model-invocable entries are advertised, mapped to `AgentSkill` (id = name,
 * name = name). Any missing service, failed mount, or empty catalogue falls
 * back to the built-in `chat` skill.
 *
 * @param agentPresets - the preset roster, or undefined.
 * @param skills - the skill registry, or undefined.
 * @param preset - the instance's preset id; undefined = deployment default.
 */
export async function derivePresetSkills(agentPresets, skills, preset) {
    if (agentPresets?.standingKeyFor === undefined || skills === undefined)
        return chatFallbackSkills();
    try {
        const scope = await agentPresets.standingKeyFor(preset);
        const rows = await skills.list({ scope });
        const advertised = rows
            .filter((row) => row.invocation?.modelInvocable !== false)
            .map((row) => ({
            id: row.name,
            name: row.name,
            ...(row.description !== undefined && row.description.length > 0 ? { description: row.description } : {}),
        }));
        return advertised.length > 0 ? advertised : chatFallbackSkills();
    }
    catch {
        return chatFallbackSkills();
    }
}
/** The managed env-var name backing one inbound instance's auth token. */
export function inboundAuthEnv(id) {
    return `A2A_INBOUND_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}
/** Skills for one instance: a manifest's explicit list wins, otherwise preset-derived. */
async function skillsForRecord(host, record) {
    if (record.cwd !== undefined) {
        try {
            const manifest = await readWorkspaceManifest(record.cwd);
            if (manifest?.skills !== undefined && manifest.skills.length > 0) {
                return manifest.skills.map((skill) => ({
                    id: skill.id,
                    name: skill.name,
                    ...(skill.description !== undefined ? { description: skill.description } : {}),
                }));
            }
        }
        catch {
            // Invalid manifest: fall through to preset-derived skills; syncWorkspaces reports the error.
        }
    }
    return derivePresetSkills(host.agentPresets, host.skills, record.preset ?? host.defaultPresetId);
}
/**
 * Resolve one inbound instance's bearer token: the credentials service first
 * (per-call layered read; the GUI writes here), then the process environment
 * (external `export` of the same name keeps working).
 */
export async function resolveAuthToken(credentials, envName) {
    if (envName === undefined)
        return undefined;
    try {
        const stored = await credentials?.resolve(envName);
        if (stored !== undefined && stored.value.length > 0)
            return stored.value;
    }
    catch {
        // fall through to the process environment
    }
    const direct = process.env[envName];
    return direct !== undefined && direct.length > 0 ? direct : undefined;
}
/** Credentials first, then the record's local fallback token. */
async function inboundToken(host, record) {
    const stored = await resolveAuthToken(host.credentials, record.authTokenEnv);
    return stored ?? record.authToken;
}
/** A short, UTF-8-safe title for an inbound A2A session (first prompt, not the model). */
export function inboundSessionTitle(serverName, firstPrompt) {
    const cleaned = String(firstPrompt ?? '')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const words = cleaned.split(' ').filter(Boolean).slice(0, 8).join(' ');
    const snippet = [...(words || 'A2A Task')].slice(0, 48).join('').trim() || 'A2A Task';
    const prefix = String(serverName ?? '')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const full = prefix ? `${prefix} · ${snippet}` : snippet;
    const truncate = (text, maxBytes) => {
        let out = '';
        for (const char of text) {
            if (Buffer.byteLength(out + char, 'utf8') > maxBytes)
                break;
            out += char;
        }
        return out;
    };
    // DSH's session-title default maxTitleBytes is 80; stay under it so the
    // ellipsis is not cut off by the host's own UTF-8 truncation.
    const limit = 80;
    if (Buffer.byteLength(full, 'utf8') <= limit)
        return full;
    return (truncate(full, limit - 3).trimEnd() + '…') || 'A2A Task';
}
/**
 * Give a freshly opened inbound session a durable title. Session-title's
 * automatic fallback only accepts `source.kind === 'user'`; A2A messages use
 * their own producer source kind, so without this explicit rename every
 * inbound task shows up as an unnamed session in the DSH list.
 */
export function nameInboundSession(host, record, info) {
    const service = probeService(host.ctx, 'sessionTitle', 'rename');
    if (service === undefined)
        return;
    let session = info.session;
    if (session === undefined) {
        const sessions = probeService(host.ctx, 'sessions', 'get');
        session = sessions?.get(info.sessionId);
    }
    if (session === undefined)
        return;
    try {
        // Never overwrite a title the user already set.
        if (service.get?.(session)?.source?.kind === 'user')
            return;
        service.rename(session, inboundSessionTitle(record.name, info.firstPrompt));
    }
    catch (error) {
        host.logger.warn(`[a2a:${record.id}] session title rename failed: ${String(error)}`);
    }
}
/** Assemble one live instance (skills and auth token already resolved). */
/** Resolve an instance's session cwd: a usable absolute directory wins, otherwise the deployment default. */
export function resolveInboundCwd(cwd, fallback) {
    const trimmed = cwd?.trim();
    if (trimmed !== undefined && trimmed.length > 0 && isAbsolute(trimmed) && existsSync(trimmed))
        return trimmed;
    return fallback;
}
function assemble(record, skills, authToken, host) {
    const endpointPath = record.endpointPath;
    const cardPath = `${endpointPath.replace(/\/$/, '')}/agent-card.json`;
    const preset = record.preset ?? host.defaultPresetId;
    const traceEnabled = host.inboundTrace && (record.trace ?? host.inboundTrace);
    const tasks = new ScopedTaskStore(host.tasks, record.id);
    const card = buildCard({
        baseUrl: host.defaultBaseUrl,
        endpointPath,
        name: record.name,
        description: record.description,
        version: record.version,
        skills,
        trace: traceEnabled,
        ...(authToken !== undefined ? { authToken } : {}),
        ...(host.attachments !== undefined
            ? { inputModes: ['text/plain', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/octet-stream'] }
            : {}),
    });
    // One preset-bound session pool per instance. The instance id is part of the
    // derived session id so two instances cannot share a DSH session just
    // because a client reused the same contextId.
    const workspaceRegistry = probeService(host.ctx, 'workspaceRegistry', 'resolveByPath');
    const sessions = new ContextSessionRegistry();
    const sessionPool = host.agents
        ? new ContextSessionPool(host.agents, {
            cwd: resolveInboundCwd(record.cwd, host.sessionCwd),
            sessionNamespace: record.id,
            ...(host.agentPresets !== undefined ? { agentPresets: host.agentPresets } : {}),
            ...(preset !== undefined ? { presetId: () => preset } : {}),
            ...(host.attachments !== undefined ? { attachments: host.attachments } : {}),
            // `?.()` yields `{ provider?, model? } | undefined`, matching the
            // AgentRuntimeOptions.resolveAgentOptions signature under
            // exactOptionalPropertyTypes.
            resolveAgentOptions: () => host.resolveDefaultModel?.(),
            // First open of a context's session: persist the contextId → sessionId
            // binding so the durable store agrees with the pool. The scoped store
            // namespaces the binding by inbound instance. The write is memory-first
            // (write-chain visible); a durability failure must not fail the task
            // that just opened the session — log and continue.
            ...(workspaceRegistry !== undefined
                ? {
                    workspaceRegistry,
                    onWorkspaceAttachError: (err) => host.logger.error(`[a2a:${record.id}] workspace attach failed: ${String(err)}`),
                }
                : {}),
            onSessionOpened: (info) => {
                nameInboundSession(host, record, info);
                return tasks.setContextSession(info.contextId, info.sessionId)
                    .catch((err) => {
                    host.logger.error(`[a2a:${record.id}] context binding persist failed: ${String(err)}`);
                });
            },
        })
        : undefined;
    const sessionExecutor = sessionPool ? createSessionExecutor(sessionPool) : refuseExecutor('no agent loop mounted');
    const subagentExecutor = sessionPool !== undefined && host.subagents !== undefined
        ? createSubagentExecutor({ pool: sessionPool, subagents: host.subagents, provider: host.subagentProvider })
        : undefined;
    const executors = new ExecutorSet({ chat: 'session' }, sessionExecutor, subagentExecutor);
    const inbound = new LiveInboundRegistry();
    const skillIds = new Set(skills.map((s) => s.id));
    const gate = async (input) => {
        if (!skillIds.has(input.skill)) {
            return { ok: false, reason: `unknown skill "${input.skill}"` };
        }
        const decision = {
            contextId: input.contextId,
            skill: input.skill,
            parts: input.parts,
            remotePeerId: input.remotePeerId,
        };
        const decided = await host.ctx.waterfall('a2a/inbound-task', decision, async () => decision);
        host.logger.info(`[a2a:${record.id}] inbound skill=${decided.skill} rejected=${decided.rejected?.reason ?? 'no'}`);
        if (decided.rejected !== undefined)
            return { ok: false, reason: decided.rejected.reason };
        return { ok: true };
    };
    const server = new A2AServer({
        card,
        store: tasks,
        executors,
        ...(authToken !== undefined ? { authToken } : {}),
        requireAuth: true,
        cardPath,
        gate,
        traceEnabled,
        // Stamp this instance onto its task records (session views attribute
        // contexts to the inbound instance they arrived through).
        serverId: record.id,
        ...(host.metrics !== undefined ? { metrics: host.metrics } : {}),
        ...(host.taskTimeoutMs !== undefined ? { taskTimeoutMs: host.taskTimeoutMs } : {}),
        ...(host.requestsPerMinute !== undefined ? { requestsPerMinute: host.requestsPerMinute } : {}),
        ...(host.maxConcurrentTasks !== undefined ? { maxConcurrentTasks: host.maxConcurrentTasks } : {}),
        onInbound: (facts) => inbound.note({
            method: facts.method,
            ...(facts.source !== undefined ? { source: facts.source } : {}),
            taskIds: facts.taskIds,
            streaming: facts.streaming,
        }),
        onTaskSettled: (taskId) => {
            host.logger.info(`[a2a:${record.id}] task settled ${taskId}`);
            inbound.settle(taskId);
        },
        // Feed the per-instance session registry so the session view's
        // "streaming" column reflects live SSE subscriptions per task.
        onStreamOpen: ({ taskId }) => sessions.noteStreamOpen(taskId),
        onStreamClose: (taskId) => sessions.noteStreamClose(taskId),
    });
    const routes = new A2aRoutes(host.webServer, server, cardPath, host.maxBodyBytes ?? 1_048_576);
    return {
        id: record.id,
        name: record.name,
        record,
        preset,
        skills,
        card,
        server,
        routes,
        inbound,
        sessions,
        ...(sessionPool !== undefined ? { sessionPool } : {}),
        executors,
        endpointPath,
        cardPath,
        hasAuth: authToken !== undefined,
        traceEnabled,
        dispose: () => {
            routes.dispose();
            sessions.clear();
            void executors.disposeAll().catch(() => { });
        },
    };
}
/** Persisted-instance store over the inbound_servers table. */
export class DomainInboundStore {
    table;
    static KEY(id) {
        return `in:${id}`;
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
            if (!key.startsWith('in:'))
                continue;
            const parsed = safeParse(raw);
            if (parsed !== undefined)
                out.push(parsed);
        }
        return out;
    }
    get(id) {
        const raw = this.table.get(DomainInboundStore.KEY(id));
        return raw === undefined ? undefined : safeParse(raw);
    }
    async save(record) {
        await this.table.put(DomainInboundStore.KEY(record.id), JSON.stringify(record));
    }
    async remove(id) {
        await this.table.put(DomainInboundStore.KEY(id), '');
    }
}
function safeParse(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed.id !== 'string' || typeof parsed.name !== 'string')
            return undefined;
        return parsed;
    }
    catch {
        return undefined;
    }
}
/** Manages the live set of inbound server instances. */
export class InboundServerManager {
    host;
    store;
    live = new Map();
    constructor(host, store) {
        this.host = host;
        this.store = store;
    }
    /** Assemble every persisted instance (skills derived per preset). */
    async boot() {
        for (const record of this.store.list()) {
            try {
                const skills = await skillsForRecord(this.host, record);
                const token = await inboundToken(this.host, record);
                const live = assemble(record, skills, token, this.host);
                this.live.set(record.id, live);
                if (record.enabled && token !== undefined)
                    live.routes.enable();
                else if (record.enabled)
                    this.host.logger.warn(`[a2a:${record.id}] bearer token missing; routes stay unpublished`);
            }
            catch (err) {
                this.host.logger.error(`[a2a:${record.id}] failed to assemble: ${String(err.message)}`);
            }
        }
        try {
            await this.syncWorkspaces();
        }
        catch (err) {
            this.host.logger.error(`[a2a] workspace sync failed: ${String(err.message)}`);
        }
    }
    list() {
        return [...this.live.values()];
    }
    get(id) {
        return this.live.get(id);
    }
    /** Create, persist, and assemble a new inbound instance. */
    async add(input) {
        const id = this.newId(input.name);
        if (this.live.has(id))
            return { ok: false, message: `inbound server ${id} already exists` };
        const preset = input.preset ?? this.host.defaultPresetId;
        const record = {
            id,
            name: input.name,
            description: input.description,
            version: input.version,
            endpointPath: input.endpointPath ?? `/a2a/${id}`,
            ...(preset !== undefined ? { preset } : {}),
            ...(input.cwd !== undefined && input.cwd.trim() ? { cwd: input.cwd.trim() } : {}),
            ...(input.authTokenEnv !== undefined ? { authTokenEnv: input.authTokenEnv } : {}),
            ...(input.trace !== undefined ? { trace: input.trace } : {}),
            enabled: input.enabled ?? true,
        };
        try {
            const skills = await skillsForRecord(this.host, record);
            const token = await inboundToken(this.host, record);
            const live = assemble(record, skills, token, this.host);
            await this.store.save(record);
            this.live.set(id, live);
            if (record.enabled && token !== undefined)
                live.routes.enable();
            return {
                ok: true,
                message: token === undefined
                    ? `inbound server "${record.name}" created; set a Bearer token to publish it`
                    : `inbound server "${record.name}" created`,
                id,
            };
        }
        catch (err) {
            return { ok: false, message: `failed to create inbound server: ${String(err.message)}` };
        }
    }
    /** Persist, rebuild (re-deriving skills), and apply a patch onto a live instance. */
    async update(id, patch) {
        const live = this.live.get(id);
        const stored = this.store.get(id);
        if (live === undefined || stored === undefined)
            return { ok: false, message: `inbound server ${id} not found` };
        const { cwd: _storedCwd, ...storedWithoutCwd } = stored;
        const next = {
            ...storedWithoutCwd,
            name: patch.name ?? stored.name,
            description: patch.description ?? stored.description,
            version: patch.version ?? stored.version,
            endpointPath: patch.endpointPath ?? stored.endpointPath,
            ...(patch.preset !== undefined ? { preset: patch.preset } : {}),
            ...(patch.cwd !== undefined
                ? (patch.cwd.trim() ? { cwd: patch.cwd.trim() } : {})
                : (stored.cwd !== undefined ? { cwd: stored.cwd } : {})),
            ...(patch.authTokenEnv !== undefined ? { authTokenEnv: patch.authTokenEnv } : {}),
            ...(patch.trace !== undefined ? { trace: patch.trace } : {}),
            enabled: stored.enabled,
        };
        try {
            await this.store.save(next);
            const skills = await skillsForRecord(this.host, next);
            const token = await inboundToken(this.host, next);
            const replaced = assemble(next, skills, token, this.host);
            // Preserve the route registration state while swapping runtime halves.
            const wasEnabled = live.routes.active;
            live.dispose();
            this.live.set(id, replaced);
            if ((wasEnabled || next.enabled) && token !== undefined)
                replaced.routes.enable();
            return { ok: true, message: `inbound server ${id} updated` };
        }
        catch (err) {
            return { ok: false, message: `failed to update inbound server: ${String(err.message)}` };
        }
    }
    /**
     * Set (or clear) an inbound instance's bearer token. The value is written to
     * the credentials service under this instance's managed env-var name; the
     * record stores only that name and the live instance is rebuilt.
     */
    async setAuth(id, token) {
        const live = this.live.get(id);
        const stored = this.store.get(id);
        if (live === undefined || stored === undefined)
            return { ok: false, message: `inbound server ${id} not found` };
        const credentials = this.host.credentials;
        const envName = inboundAuthEnv(id);
        try {
            if (token === undefined || token.length === 0) {
                if (credentials !== undefined)
                    await credentials.unset(envName);
                const { authTokenEnv: _dropped, authToken: _fallback, ...rest } = stored;
                await this.store.save(rest);
                const skills = await skillsForRecord(this.host, rest);
                const replaced = assemble(rest, skills, undefined, this.host);
                live.dispose();
                this.live.set(id, replaced);
                replaced.routes.disable();
                return { ok: true, message: `inbound server ${id} auth cleared; routes unpublished until a token is set` };
            }
            if (credentials !== undefined) {
                await credentials.set(envName, token);
                const next = { ...stored, authTokenEnv: envName };
                await this.store.save(next);
                const skills = await skillsForRecord(this.host, next);
                const replaced = assemble(next, skills, token, this.host);
                const wasEnabled = live.routes.active;
                live.dispose();
                this.live.set(id, replaced);
                if (wasEnabled || next.enabled)
                    replaced.routes.enable();
                return { ok: true, message: `inbound server ${id} auth set (${envName})` };
            }
            // No credentials service (minimal/local composition): keep the token in the
            // local domain record so the forced-Bearer endpoint can still be published.
            const next = { ...stored, authTokenEnv: envName, authToken: token };
            await this.store.save(next);
            const skills = await skillsForRecord(this.host, next);
            const replaced = assemble(next, skills, token, this.host);
            const wasEnabled = live.routes.active;
            live.dispose();
            this.live.set(id, replaced);
            if (wasEnabled || next.enabled)
                replaced.routes.enable();
            return { ok: true, message: `inbound server ${id} auth set (${envName})` };
        }
        catch (err) {
            return { ok: false, message: `failed to set inbound auth: ${String(err.message)}` };
        }
    }
    /** Enable/disable an instance's routes. */
    setEnabled(id, enabled) {
        const live = this.live.get(id);
        if (live === undefined)
            return { ok: false, message: `inbound server ${id} not found` };
        if (enabled) {
            if (!live.hasAuth) {
                return { ok: false, message: `inbound server ${id} requires a Bearer token before it can be enabled` };
            }
            live.routes.enable();
        }
        else
            live.routes.disable();
        const stored = this.store.get(id);
        if (stored !== undefined) {
            void this.store.save({ ...stored, enabled }).catch(() => { });
        }
        return { ok: true, message: `inbound server ${id} ${enabled ? 'enabled' : 'disabled'}` };
    }
    /** Remove, dispose, and unpersist an instance. */
    async remove(id) {
        const live = this.live.get(id);
        if (live === undefined)
            return { ok: false, message: `inbound server ${id} not found` };
        live.dispose();
        this.live.delete(id);
        await this.store.remove(id);
        return { ok: true, message: `inbound server ${id} removed` };
    }
    /** Persist + rebuild a live instance from a record, preserving route state. */
    async rebuild(record) {
        const live = this.live.get(record.id);
        const skills = await skillsForRecord(this.host, record);
        const token = await inboundToken(this.host, record);
        const replaced = assemble(record, skills, token, this.host);
        const wasEnabled = live?.routes.active ?? record.enabled;
        live?.dispose();
        this.live.set(record.id, replaced);
        if ((wasEnabled || record.enabled) && token !== undefined)
            replaced.routes.enable();
        else if (record.enabled && token === undefined)
            this.host.logger.warn(`[a2a:${record.id}] bearer token missing; routes stay unpublished`);
    }
    async persistAndRebuild(record) {
        await this.store.save(record);
        await this.rebuild(record);
    }
    /**
     * Sync workspaces with `.dsh/a2a.yml` manifests. Manifest fields override
     * the stored instance; a manifest without an instance creates one with a
     * deterministic id; `enabled: false` disables the instance. Workspaces
     * without a manifest are left untouched (GUI-selected instances persist).
     * Best-effort: one bad manifest never blocks the rest.
     */
    async syncWorkspaces() {
        const registry = this.host.workspaceRegistry;
        if (registry === undefined)
            return;
        let workspaces;
        try {
            workspaces = registry.list();
        }
        catch (err) {
            this.host.logger.error(`[a2a] workspace list failed: ${String(err.message)}`);
            return;
        }
        for (const workspace of workspaces) {
            try {
                await this.syncWorkspace(workspace);
            }
            catch (err) {
                this.host.logger.error(`[a2a] workspace sync failed for ${workspace.path}: ${String(err.message)}`);
            }
        }
    }
    async syncWorkspace(workspace) {
        const manifest = await readWorkspaceManifest(workspace.path);
        if (manifest === undefined)
            return;
        const existing = this.store.list().find((record) => record.cwd === workspace.path);
        if (existing === undefined) {
            const id = workspaceInstanceId(workspace.path);
            const record = {
                id,
                name: manifest.name ?? workspace.title,
                description: manifest.description ?? '',
                version: manifest.version ?? '1.0.0',
                endpointPath: manifest.endpointPath ?? `/a2a/${id}`,
                ...(manifest.preset !== undefined ? { preset: manifest.preset } : {}),
                cwd: workspace.path,
                ...(manifest.authTokenEnv !== undefined ? { authTokenEnv: manifest.authTokenEnv } : {}),
                ...(manifest.trace !== undefined ? { trace: manifest.trace } : {}),
                enabled: manifest.enabled ?? true,
            };
            if (this.live.has(id))
                return;
            const skills = await skillsForRecord(this.host, record);
            const token = await inboundToken(this.host, record);
            const live = assemble(record, skills, token, this.host);
            await this.store.save(record);
            this.live.set(id, live);
            if (record.enabled && token !== undefined)
                live.routes.enable();
            else if (record.enabled)
                this.host.logger.warn(`[a2a:${id}] bearer token missing; routes stay unpublished`);
            return;
        }
        const next = { ...existing };
        let changed = false;
        const apply = (key, value) => {
            if (value !== undefined && existing[key] !== value) {
                next[key] = value;
                changed = true;
            }
        };
        apply('name', manifest.name);
        apply('description', manifest.description);
        apply('version', manifest.version);
        apply('preset', manifest.preset);
        apply('authTokenEnv', manifest.authTokenEnv);
        apply('trace', manifest.trace);
        apply('endpointPath', manifest.endpointPath);
        if (manifest.enabled !== undefined && existing.enabled !== manifest.enabled)
            changed = true;
        if (!changed)
            return;
        await this.persistAndRebuild(manifest.enabled !== undefined ? { ...next, enabled: manifest.enabled } : next);
    }
    /** Publish a workspace (GUI selection): create an instance bound to its path. */
    async publishWorkspace(path, preset) {
        const existing = this.store.list().find((record) => record.cwd === path);
        if (existing !== undefined) {
            if (!existing.enabled)
                await this.setEnabled(existing.id, true);
            return { ok: true, message: `workspace ${path} already published as ${existing.id}` };
        }
        const title = path.replace(/\/$/, '').split('/').pop() ?? 'workspace';
        return this.add({
            name: title,
            description: '',
            version: '1.0.0',
            cwd: path,
            ...(preset !== undefined ? { preset } : {}),
        });
    }
    /** Workspace registry view merged with publish state and manifest presence. */
    listWorkspaces() {
        const registry = this.host.workspaceRegistry;
        if (registry === undefined)
            return [];
        let workspaces;
        try {
            workspaces = registry.list();
        }
        catch {
            return [];
        }
        return workspaces.map((workspace) => {
            const instance = this.store.list().find((record) => record.cwd === workspace.path);
            return {
                id: workspace.id,
                path: workspace.path,
                title: workspace.title,
                hasManifest: existsSync(join(workspace.path, '.dsh', 'a2a.yml')),
                ...(instance !== undefined ? { instanceId: instance.id, enabled: instance.enabled, ...(instance.preset !== undefined ? { preset: instance.preset } : {}), ...(instance.authTokenEnv !== undefined ? { authTokenEnv: instance.authTokenEnv } : {}) } : {}),
            };
        });
    }
    /** Dispose every instance. */
    disposeAll() {
        for (const live of this.live.values())
            live.dispose();
        this.live.clear();
    }
    newId(seed) {
        const slug = seed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
        return `${slug}-${this.host.newId()}`;
    }
}
//# sourceMappingURL=inbound-manager.js.map