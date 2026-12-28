/**
 * @hanphone/dsh-a2a — Cordis plugin entry.
 *
 * Mounts the A2A v1.0.1 dual-end plugin as a MULTI-INSTANCE composition: an
 * arbitrary set of inbound A2A servers (each a preset-bound session pool, its
 * own endpoint + AgentCard + creator-declared skills + auth) and an arbitrary
 * set of outbound A2A connections (each a remote URL + preset + timeout).
 * Instances are persisted in the `a2a` domain (`inbound_servers` /
 * `outbound_servers` tables) and created/edited/started/stopped entirely from
 * the GUI — the plugin `Config` is minimal and instance setup is not
 * patch-config driven. The protocol surface is aligned with the official A2A
 * v1.0.1 spec (see docs/reference/http-api.md).
 *
 * Optional services are probed rather than injected so a composition lacking
 * one half idles just that half; only the storage domain is required.
 *
 * Function-plugin export shape: named `name`/`inject`/`Config`/`apply`, no
 * default export (mixing forms makes the Loader drop the namespace).
 * @module dsh-a2a
 */
import z from '@deepseek-ai/schemastery';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { openDomain, DomainTaskStore } from "./server/store.js";
import { probeService } from "./server/exec/agent-runtime.js";
import { aggregateSessionViews } from "./server/session-registry.js";
import { A2aMetrics } from "./server/metrics.js";
import { isTerminal, Role } from "./protocol.js";
import { handleApiRequest } from "./api.js";
import { createUpdateChecker } from "./update.js";
import { A2AService } from "./service.js";
import { buildA2aCommand } from "./commands.js";
import { InboundServerManager, DomainInboundStore, resolveAuthToken } from "./servers/inbound-manager.js";
import { OutboundServerManager, DomainOutboundStore } from "./servers/outbound-manager.js";
export const name = 'a2a';
/** Only the storage domain is required; the other halves are probed. */
export const inject = ['storageDomain'];
/** Loader-validated config schema (defaults applied by the Loader). */
export const Config = z.object({
    baseUrl: z.string(),
    subagentProvider: z.string().default('in-process'),
    defaultTimeoutMs: z.number().default(60_000),
    inboundTimeoutMs: z.number().default(600_000),
    requestsPerMinute: z.number().default(120),
    maxConcurrentTasks: z.number().default(32),
    maxBodyBytes: z.number().default(1_048_576),
    outboundRefreshMs: z.number().default(300_000),
    inboundTrace: z.boolean().default(false),
});
export function apply(ctx, config) {
    const logger = ctx.logger('a2a');
    const subagentProvider = config.subagentProvider;
    const inboundCwd = inboundSessionCwd();
    // One checker per plugin instance: the dashboard version strip and the
    // explicit update check share its six-hour cache, while snapshot traffic
    // never reaches the network.
    const updateChecker = createUpdateChecker({ packageRoot: pluginPackageRoot() });
    ctx.inject(['storageDomain'], (ctx) => {
        ctx.effect(async () => {
            const domain = await openDomain(ctx.storageDomain);
            const store = new DomainTaskStore(domain);
            // Probe the optional host services each half uses.
            const webServer = probeService(ctx, 'webServer', 'register');
            const tools = probeService(ctx, 'tools', 'register');
            const agents = probeService(ctx, 'agents', 'create');
            const agentPresets = probeService(ctx, 'agentPresets', 'list');
            const skills = probeService(ctx, 'skills', 'list');
            const credentials = probeService(ctx, 'credentials', 'resolve');
            const subagents = probeService(ctx, 'subagents', 'start');
            const attachments = probeService(ctx, 'attachments', 'admitPromptContent');
            const workspaceRegistry = probeService(ctx, 'workspaceRegistry', 'list');
            const metrics = new A2aMetrics();
            const commandsRef = probeService(ctx, 'commands', 'register');
            const baseUrl = config.baseUrl ?? `http://127.0.0.1:${webServerPort(webServer) ?? process.env['DSH_A2A_PORT'] ?? '3000'}`;
            // ── inbound manager ───────────────────────────────────────────────
            const inboundHost = {
                ctx,
                webServer: webServer ?? { register: noopRegister },
                tasks: store,
                logger,
                ...(agents !== undefined ? { agents } : {}),
                ...(agentPresets !== undefined ? { agentPresets } : {}),
                ...(skills !== undefined ? { skills } : {}),
                ...(credentials !== undefined ? { credentials } : {}),
                ...(subagents !== undefined ? { subagents } : {}),
                ...(attachments !== undefined ? { attachments } : {}),
                ...(workspaceRegistry !== undefined ? { workspaceRegistry } : {}),
                metrics,
                taskTimeoutMs: config.inboundTimeoutMs,
                requestsPerMinute: config.requestsPerMinute,
                maxConcurrentTasks: config.maxConcurrentTasks,
                maxBodyBytes: config.maxBodyBytes,
                ...(agentPresets?.defaultId !== undefined ? { defaultPresetId: agentPresets.defaultId } : {}),
                resolveDefaultModel: () => resolveDefaultModel(ctx),
                sessionCwd: inboundCwd,
                defaultBaseUrl: baseUrl,
                subagentProvider,
                inboundTrace: config.inboundTrace,
                newId: () => crypto.randomUUID().slice(0, 8),
            };
            const inboundManager = new InboundServerManager(inboundHost, new DomainInboundStore(domain.inbound_servers));
            await inboundManager.boot();
            // ── outbound manager ──────────────────────────────────────────────
            const outboundHost = {
                registrar: { register: (def) => tools?.register(def) },
                tokenOf: async (env) => (env ? await resolveAuthToken(credentials, env) : undefined),
                ...(credentials !== undefined ? { credentials } : {}),
                onError: (message) => logger.warn(message),
                defaultTimeoutMs: config.defaultTimeoutMs,
                refreshIntervalMs: config.outboundRefreshMs,
                metrics,
            };
            const outboundManager = new OutboundServerManager(outboundHost, domain.agents, new DomainOutboundStore(domain.outbound_servers), () => `out-${crypto.randomUUID().slice(0, 12)}`);
            outboundManager.boot();
            // ── service facade + commands + GUI API ───────────────────────────
            const impl = makeFacade({ domain, store, inboundManager, outboundManager, agentPresets, metrics, logger: logger.info.bind(logger) });
            new A2AService(ctx, impl);
            if (commandsRef !== undefined) {
                ctx.effect(() => commandsRef.register(buildA2aCommand(impl)), 'a2a: command');
            }
            if (webServer !== undefined) {
                ctx.effect(() => webServer.register({
                    kind: 'prefix',
                    path: '/a2a/api',
                    handler: (req, res) => handleApiRequest(req, res, impl, updateChecker),
                }), 'a2a: dashboard api');
            }
            else {
                logger.warn('a2a: webServer not mounted; GUI dashboard API idle');
            }
            return async () => {
                inboundManager.disposeAll();
                await outboundManager.disposeAll();
                await domain.close();
            };
        }, 'a2a: multi-instance composition');
    });
}
/** Facade closure over the two managers (commands and `ctx.a2a` consumers). */
function makeFacade(host) {
    const inboundView = (id) => {
        const live = host.inboundManager.get(id);
        if (live === undefined)
            return undefined;
        const r = live.record;
        return {
            id: r.id,
            name: r.name,
            description: r.description,
            version: r.version,
            endpointPath: live.endpointPath,
            // Effective preset: the record's, else the deployment default.
            ...(live.preset !== undefined ? { preset: live.preset } : {}),
            ...(r.cwd !== undefined ? { cwd: r.cwd } : {}),
            ...(r.authTokenEnv !== undefined ? { authTokenEnv: r.authTokenEnv } : {}),
            cardPath: live.cardPath,
            ...(live.card.supportedInterfaces?.[0]?.url !== undefined ? { cardUrl: live.card.supportedInterfaces[0].url } : {}),
            enabled: live.routes.active,
            trace: live.traceEnabled,
            skills: live.skills.map((s) => ({ id: s.id, name: s.name, ...(s.description != null ? { description: s.description } : {}) })),
        };
    };
    // Cancel every non-terminal task of one context through whichever instance
    // owns the shared task store (abort is idempotent per task record). When a
    // serverId is supplied, the action is scoped to that instance.
    const cancelContextTasks = (contextId, serverId) => {
        let canceled = 0;
        for (const task of host.store.list()) {
            if (task.contextId !== contextId || isTerminal(task.state))
                continue;
            if (serverId !== undefined && task.serverId !== serverId)
                continue;
            for (const live of host.inboundManager.list()) {
                if (live.server.abort(task.taskId)) {
                    canceled += 1;
                    break;
                }
            }
        }
        return canceled;
    };
    // Aggregate the session layer: live observations (streaming, pool handles)
    // folded over the shared task store, grouped by (serverId, contextId).
    const sessionViews = () => aggregateSessionViews(host.store.list(), host.inboundManager.list());
    const audit = (kind, detail, serverId) => {
        host.metrics.recordAudit({ kind, detail, ...(serverId !== undefined ? { serverId } : {}) });
    };
    const taskPage = (query = {}) => {
        const filtered = host.store.list()
            .filter((task) => query.serverId === undefined || task.serverId === query.serverId)
            .filter((task) => query.contextId === undefined || task.contextId === query.contextId)
            .filter((task) => query.state === undefined || task.state === query.state)
            .sort((a, b) => (a.updatedAt === b.updatedAt ? (a.taskId < b.taskId ? 1 : -1) : (a.updatedAt < b.updatedAt ? 1 : -1)));
        const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
        const offset = Math.max(0, Math.floor(query.offset ?? 0));
        const tasks = filtered.slice(offset, offset + limit);
        return {
            tasks,
            total: filtered.length,
            nextOffset: offset + tasks.length < filtered.length ? offset + tasks.length : null,
        };
    };
    return {
        status() {
            return {
                inbounds: host.inboundManager.list().map((live) => inboundView(live.id)).filter((v) => v !== undefined),
                outbounds: host.outboundManager.list(),
                tasks: host.store.list().length,
                sessions: sessionViews(),
            };
        },
        async presets() {
            if (host.agentPresets === undefined)
                return [];
            const defaultId = host.agentPresets.defaultId;
            try {
                return (await host.agentPresets.list()).map((p) => ({
                    id: p.id,
                    ...(p.name !== undefined ? { name: p.name } : {}),
                    ...(p.description !== undefined ? { description: p.description } : {}),
                    ...(defaultId !== undefined && p.id === defaultId ? { isDefault: true } : {}),
                }));
            }
            catch {
                return [];
            }
        },
        // ── inbound ─────────────────────────────────────────────────────────
        listInboundServers() {
            return host.inboundManager.list().map((live) => inboundView(live.id)).filter((v) => v !== undefined);
        },
        async createInboundServer(input) {
            const result = await host.inboundManager.add({
                name: input.name,
                description: input.description,
                version: input.version,
                ...(input.endpointPath !== undefined ? { endpointPath: input.endpointPath } : {}),
                ...(input.preset !== undefined ? { preset: input.preset } : {}),
                ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
                ...(input.authTokenEnv !== undefined ? { authTokenEnv: input.authTokenEnv } : {}),
                ...(input.trace !== undefined ? { trace: input.trace } : {}),
                ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            });
            host.logger(`[a2a] inbound created: ${result.message}`);
            audit('inbound.create', result.message, result.id);
            return result;
        },
        async removeInboundServer(id) {
            const result = await host.inboundManager.remove(id);
            audit('inbound.remove', result.message, id);
            return result;
        },
        listWorkspaces() {
            return host.inboundManager.listWorkspaces();
        },
        async publishWorkspace(path, preset) {
            const result = await host.inboundManager.publishWorkspace(path, preset);
            audit('workspace.publish', result.message);
            return result;
        },
        async unpublishWorkspace(id) {
            const result = await host.inboundManager.remove(id);
            audit('workspace.unpublish', result.message, id);
            return result;
        },
        async rescanWorkspaces() {
            try {
                await host.inboundManager.syncWorkspaces();
                return { ok: true, message: 'workspaces rescanned' };
            }
            catch (err) {
                return { ok: false, message: `workspace rescan failed: ${String(err.message)}` };
            }
        },
        async setInboundServerEnabled(id, enabled) {
            const result = host.inboundManager.setEnabled(id, enabled);
            audit('inbound.enable', result.message, id);
            return result;
        },
        async updateInboundServer(id, patch) {
            const result = await host.inboundManager.update(id, patch);
            audit('inbound.update', result.message, id);
            return result;
        },
        async setInboundAuth(id, token) {
            const result = await host.inboundManager.setAuth(id, token);
            audit('inbound.setAuth', result.message, id);
            return result;
        },
        agentCard(id) {
            return host.inboundManager.get(id)?.card;
        },
        async sendTestMessage(id, input) {
            const live = host.inboundManager.get(id);
            if (live === undefined)
                throw new Error(`inbound server ${id} not found`);
            const message = {
                messageId: crypto.randomUUID(),
                role: Role.USER,
                ...(input.contextId !== undefined ? { contextId: input.contextId } : {}),
                parts: [{ text: input.text }],
                ...(input.skill !== undefined ? { metadata: { skill: input.skill } } : {}),
            };
            return live.server.sendTest(message);
        },
        // ── outbound ────────────────────────────────────────────────────────
        listOutboundServers() {
            return [...host.outboundManager.list()];
        },
        async createOutboundServer(input) {
            const result = await host.outboundManager.add({
                ...(input.id !== undefined ? { id: input.id } : {}),
                name: input.name,
                agentCardUrl: input.agentCardUrl,
                ...(input.bearerTokenEnv !== undefined ? { bearerTokenEnv: input.bearerTokenEnv } : {}),
                ...(input.preset !== undefined ? { preset: input.preset } : {}),
                enabled: input.enabled ?? true,
                timeoutMs: input.timeoutMs ?? host.outboundManager.defaultTimeoutMs,
                ...(input.disabledSkills !== undefined ? { disabledSkills: input.disabledSkills } : {}),
                ...(input.skillOverrides !== undefined ? { skillOverrides: input.skillOverrides } : {}),
            });
            audit('outbound.create', result.message, result.id);
            return result;
        },
        async removeOutboundServer(id) {
            const result = await host.outboundManager.remove(id);
            audit('outbound.remove', result.message, id);
            return result;
        },
        async setOutboundServerEnabled(id, enabled) {
            const result = await host.outboundManager.setEnabled(id, enabled);
            audit('outbound.enable', result.message, id);
            return result;
        },
        async refreshOutboundServer(id) {
            const result = await host.outboundManager.refresh(id);
            audit('outbound.refresh', result.message, id);
            return result;
        },
        async setOutboundAuth(id, token) {
            const result = await host.outboundManager.setAuth(id, token);
            audit('outbound.setAuth', result.message, id);
            return result;
        },
        async discoverOutbound(url, bearerToken) {
            return host.outboundManager.discover(url, bearerToken);
        },
        async updateOutboundServer(id, patch) {
            const result = await host.outboundManager.update(id, patch);
            audit('outbound.update', result.message, id);
            return result;
        },
        // ── tasks ───────────────────────────────────────────────────────────
        getTask(taskId) {
            return host.store.get(taskId);
        },
        listTasks(query) {
            return taskPage(query);
        },
        async cancelTask(taskId) {
            const live = host.inboundManager.list().find((l) => l.server.abort(taskId));
            return { ok: live !== undefined, message: live !== undefined ? `task ${taskId} canceled` : `task ${taskId} not found or already terminal` };
        },
        // ── inbound sessions (per contextId) ────────────────────────────────
        listSessions() {
            return sessionViews();
        },
        async cancelSessionTasks(contextId, serverId) {
            const canceled = cancelContextTasks(contextId, serverId);
            return {
                ok: true,
                message: canceled > 0
                    ? `session ${contextId}: canceled ${canceled} active task(s)`
                    : `session ${contextId}: no active tasks`,
            };
        },
        async closeSession(contextId, serverId) {
            const canceled = cancelContextTasks(contextId, serverId);
            // Dispose every live handle for the context across instances; the next
            // task on the same contextId re-opens a fresh handle (never refused —
            // A2A has no closed-context concept, see session-registry docs).
            let closed = 0;
            for (const live of host.inboundManager.list()) {
                if (serverId !== undefined && live.id !== serverId)
                    continue;
                if (live.sessionPool !== undefined && live.sessionPool.has(contextId)) {
                    await live.sessionPool.disposeContext(contextId);
                    closed += 1;
                }
            }
            const parts = [
                ...(canceled > 0 ? [`canceled ${canceled} active task(s)`] : []),
                ...(closed > 0 ? [`closed ${closed} live session(s)`] : []),
            ];
            return {
                ok: true,
                message: parts.length > 0 ? `session ${contextId}: ${parts.join('; ')}` : `session ${contextId}: no active tasks or live sessions`,
            };
        },
        sessionMessages(contextId, serverId) {
            const matches = host.inboundManager.list().filter((live) => (serverId === undefined || live.id === serverId) && live.sessionPool?.has(contextId) === true);
            if (matches.length > 1)
                throw new Error(`session ${contextId} is ambiguous; specify serverId`);
            return matches[0]?.sessionPool?.messages(contextId) ?? [];
        },
        metrics() {
            return host.metrics.snapshot();
        },
        // ── inbound peers (aggregated across instances) ─────────────────────
        inbounds() {
            return host.inboundManager.list().flatMap((live) => live.inbound.list());
        },
        async closeInbound(peerId) {
            for (const live of host.inboundManager.list()) {
                const peers = live.inbound.activeTasksOf(peerId);
                for (const taskId of peers)
                    live.server.abort(taskId);
                const result = live.inbound.closePeer(peerId);
                if (result)
                    return { ok: true, message: `inbound peer ${peerId} closed` };
            }
            return { ok: false, message: `inbound peer ${peerId} not found` };
        },
    };
}
function resolveDefaultModel(ctx) {
    const service = probeService(ctx, 'agentDefaultModel', 'currentSelection');
    return service?.currentSelection();
}
/** Absolute stable cwd for inbound per-context sessions (never profile root). */
function inboundSessionCwd() {
    const home = join(homedir(), '.dsh');
    const dshHome = process.env['DSH_HOME'] ?? home;
    const dir = join(dshHome, 'a2a-sessions');
    try {
        mkdirSync(dir, { recursive: true });
    }
    catch {
        // cwd fallback below stays valid
    }
    return dir;
}
function noopRegister() {
    return () => { };
}
/** The plugin package root in source and bundled layouts (src/ or lib/ → root). */
function pluginPackageRoot() {
    return fileURLToPath(new URL('..', import.meta.url));
}
/** The listening port of a mounted webServer (undefined when unavailable). */
function webServerPort(webServer) {
    const candidate = webServer;
    if (candidate === undefined)
        return undefined;
    const value = typeof candidate.port === 'function' ? candidate.port() : candidate.port;
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined;
}
export { A2AServer } from "./server/a2a-server.js";
export { A2AClient, A2AError } from "./outbound/calls.js";
export { A2AService } from "./service.js";
//# sourceMappingURL=index.js.map