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
import type { Context } from '@deepseek-ai/cordis';
import { buildCard } from '../server/card.ts';
import { A2AServer } from '../server/a2a-server.ts';
import { A2aRoutes } from '../server/routes.ts';
import { ContextSessionPool, type AgentPresetsLike, type AgentRegistryLike, type AttachmentsLike, type CredentialsLike, type SkillsLike } from '../server/exec/agent-runtime.ts';
import { type SubagentsLike } from '../server/exec/subagent.ts';
import { ExecutorSet } from '../server/executor.ts';
import { LiveInboundRegistry } from '../server/inbound-registry.ts';
import { ContextSessionRegistry } from '../server/session-registry.ts';
import { type TaskStore, type InboundServerRecord } from '../server/store.ts';
import type { A2aMetrics } from '../server/metrics.ts';
import type { AgentSkill } from '../protocol.ts';
/** Web-server slice the manager registers instance routes on. */
export interface WebServerLike {
    register(route: {
        readonly kind: 'exact' | 'prefix';
        readonly path: string;
        handler(...args: unknown[]): unknown;
    }): () => void;
}
/** Host service slices one manager needs. */
export interface InboundManagerHost {
    readonly ctx: Context;
    readonly webServer: WebServerLike;
    readonly tasks: TaskStore;
    readonly logger: {
        info(message: string): void;
        warn(message: string): void;
        error(message: string): void;
    };
    readonly agents?: AgentRegistryLike;
    readonly agentPresets?: AgentPresetsLike;
    readonly skills?: SkillsLike;
    readonly credentials?: CredentialsLike;
    readonly subagents?: SubagentsLike;
    readonly attachments?: AttachmentsLike;
    /** Workspace registry (list only); when present, workspaces with a manifest are synced into inbound instances. */
    readonly workspaceRegistry?: WorkspaceListLike;
    readonly metrics?: A2aMetrics;
    readonly sessionCwd: string;
    readonly defaultBaseUrl: string;
    readonly subagentProvider: string;
    /** Deployment hard gate/default for the optional trace extension. */
    readonly inboundTrace: boolean;
    /** Per-task inbound execution budget (0 = disabled). */
    readonly taskTimeoutMs?: number;
    /** Sliding-window request limit per inbound source (0 = disabled). */
    readonly requestsPerMinute?: number;
    /** Maximum concurrent tasks per inbound instance (0 = disabled). */
    readonly maxConcurrentTasks?: number;
    /** HTTP body cap for inbound A2A routes. */
    readonly maxBodyBytes?: number;
    /** Deployment default preset id (from `agentPresets.defaultId`), when known. */
    readonly defaultPresetId?: string;
    /** Resolve the deployment's default model options (may be undefined). */
    readonly resolveDefaultModel?: () => {
        readonly provider?: string;
        readonly model?: string;
    } | undefined;
    /** Allocate a fresh stable instance id. */
    readonly newId: () => string;
}
/** One live inbound instance's runtime handle. */
export interface LiveInboundServer {
    readonly id: string;
    readonly name: string;
    readonly record: InboundServerRecord;
    /** Effective preset id (record's or the deployment default). */
    readonly preset: string | undefined;
    /** Derived skill declarations (cached at assemble time). */
    readonly skills: readonly AgentSkill[];
    readonly card: ReturnType<typeof buildCard>;
    readonly server: A2AServer;
    readonly routes: A2aRoutes;
    readonly inbound: LiveInboundRegistry;
    readonly executors: ExecutorSet;
    /** Live per-context session observation (SSE streaming per task). */
    readonly sessions: ContextSessionRegistry;
    /** Preset-bound per-context session pool; absent = no agent loop mounted. */
    readonly sessionPool?: ContextSessionPool;
    readonly endpointPath: string;
    readonly cardPath: string;
    /** Whether this instance has a bearer token; routes stay unpublished until true. */
    readonly hasAuth: boolean;
    /** Effective trace policy after the deployment gate. */
    readonly traceEnabled: boolean;
    dispose(): void;
}
/** Creator input for a new (or updated) inbound instance. */
export interface InboundCreateInput {
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly endpointPath?: string;
    /** Preset id; absent = the deployment default preset. */
    readonly preset?: string;
    /** Session working directory (workspace) for this instance; absent = the deployment default. */
    readonly cwd?: string;
    readonly authTokenEnv?: string;
    /** Allow the optional trace extension on this instance (default from config). */
    readonly trace?: boolean;
    readonly enabled?: boolean;
}
export interface OpResult {
    readonly ok: boolean;
    readonly message: string;
}
/** Built-in fallback skill when no skills service / standing mount exists. */
export declare function chatFallbackSkills(): readonly AgentSkill[];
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
export declare function derivePresetSkills(agentPresets: AgentPresetsLike | undefined, skills: SkillsLike | undefined, preset: string | undefined): Promise<readonly AgentSkill[]>;
/** The managed env-var name backing one inbound instance's auth token. */
export declare function inboundAuthEnv(id: string): string;
/** Structural slice of `ctx.workspaceRegistry` used for manifest sync. */
export interface WorkspaceListLike {
    list(): readonly {
        readonly id: string;
        readonly path: string;
        readonly title: string;
    }[];
}
/**
 * Resolve one inbound instance's bearer token: the credentials service first
 * (per-call layered read; the GUI writes here), then the process environment
 * (external `export` of the same name keeps working).
 */
export declare function resolveAuthToken(credentials: CredentialsLike | undefined, envName: string | undefined): Promise<string | undefined>;
/** A short, UTF-8-safe title for an inbound A2A session (first prompt, not the model). */
export declare function inboundSessionTitle(serverName: string, firstPrompt: string): string;
/**
 * Give a freshly opened inbound session a durable title. Session-title's
 * automatic fallback only accepts `source.kind === 'user'`; A2A messages use
 * their own producer source kind, so without this explicit rename every
 * inbound task shows up as an unnamed session in the DSH list.
 */
export declare function nameInboundSession(host: Pick<InboundManagerHost, 'ctx' | 'logger'>, record: Pick<InboundServerRecord, 'id' | 'name'>, info: {
    readonly sessionId: string;
    readonly firstPrompt: string;
    readonly session?: unknown;
}): void;
/** Assemble one live instance (skills and auth token already resolved). */
/** Resolve an instance's session cwd: a usable absolute directory wins, otherwise the deployment default. */
export declare function resolveInboundCwd(cwd: string | undefined, fallback: string): string;
/** Persisted-instance store over the inbound_servers table. */
export declare class DomainInboundStore {
    private readonly table;
    private static KEY;
    constructor(table: {
        get(key: string): string | undefined;
        put(key: string, value: string): Promise<void>;
        entries?(): IterableIterator<[string, string]>;
        keys?(): IterableIterator<string>;
    });
    list(): InboundServerRecord[];
    get(id: string): InboundServerRecord | undefined;
    save(record: InboundServerRecord): Promise<void>;
    remove(id: string): Promise<void>;
}
/** Manages the live set of inbound server instances. */
export declare class InboundServerManager {
    private readonly host;
    private readonly store;
    private readonly live;
    constructor(host: InboundManagerHost, store: DomainInboundStore);
    /** Assemble every persisted instance (skills derived per preset). */
    boot(): Promise<void>;
    list(): readonly LiveInboundServer[];
    get(id: string): LiveInboundServer | undefined;
    /** Create, persist, and assemble a new inbound instance. */
    add(input: InboundCreateInput): Promise<OpResult & {
        readonly id?: string;
    }>;
    /** Persist, rebuild (re-deriving skills), and apply a patch onto a live instance. */
    update(id: string, patch: Partial<Pick<InboundServerRecord, 'name' | 'description' | 'version' | 'endpointPath' | 'preset' | 'cwd' | 'authTokenEnv' | 'trace'>>): Promise<OpResult>;
    /**
     * Set (or clear) an inbound instance's bearer token. The value is written to
     * the credentials service under this instance's managed env-var name; the
     * record stores only that name and the live instance is rebuilt.
     */
    setAuth(id: string, token: string | undefined): Promise<OpResult>;
    /** Enable/disable an instance's routes. */
    setEnabled(id: string, enabled: boolean): OpResult;
    /** Remove, dispose, and unpersist an instance. */
    remove(id: string): Promise<OpResult>;
    /** Persist + rebuild a live instance from a record, preserving route state. */
    private rebuild;
    private persistAndRebuild;
    /**
     * Sync workspaces with `.dsh/a2a.yml` manifests. Manifest fields override
     * the stored instance; a manifest without an instance creates one with a
     * deterministic id; `enabled: false` disables the instance. Workspaces
     * without a manifest are left untouched (GUI-selected instances persist).
     * Best-effort: one bad manifest never blocks the rest.
     */
    syncWorkspaces(): Promise<void>;
    private syncWorkspace;
    /** Publish a workspace (GUI selection): create an instance bound to its path. */
    publishWorkspace(path: string, preset?: string): Promise<OpResult>;
    /** Workspace registry view merged with publish state and manifest presence. */
    listWorkspaces(): readonly {
        readonly id: string;
        readonly path: string;
        readonly title: string;
        readonly hasManifest: boolean;
        readonly instanceId?: string;
        readonly enabled?: boolean;
        readonly preset?: string;
        readonly authTokenEnv?: string;
    }[];
    /** Dispose every instance. */
    disposeAll(): void;
    private newId;
}
export type { AgentSkill };
//# sourceMappingURL=inbound-manager.d.ts.map