/**
 * The `ctx.a2a` service facade: the thin read/control surface commands, the
 * GUI API, and other plugins use. Registered as a Cordis Service so the key
 * disappears with the plugin fiber.
 * @module dsh-a2a/service
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import type { SessionView } from './server/session-registry.ts';
export type { SessionView };
/** A result with a user-facing message. */
export interface OpResult {
    readonly ok: boolean;
    readonly message: string;
}
/** Agent-preset roster row shown in the instance pickers. */
export interface PresetView {
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    /** Whether this preset is the deployment default when none is named. */
    readonly isDefault?: boolean;
}
/** A skill declaration as the GUI reads it. */
export interface SkillView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
}
/** One inbound server instance, as the GUI/facade reads it. */
export interface InboundServerView {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly endpointPath: string;
    readonly preset?: string;
    /** Per-instance session working directory (workspace); absent = deployment default. */
    readonly cwd?: string;
    readonly authTokenEnv?: string;
    readonly cardPath: string;
    readonly cardUrl?: string;
    readonly enabled: boolean;
    /** Effective trace-extension policy for this instance. */
    readonly trace: boolean;
    readonly skills: readonly SkillView[];
}
/** One outbound server instance, as the GUI/facade reads it. */
export interface OutboundServerView {
    readonly id: string;
    readonly name: string;
    readonly agentCardUrl: string;
    readonly preset?: string;
    readonly enabled: boolean;
    readonly timeoutMs: number;
    readonly state: 'connected' | 'disconnected' | 'failed';
    readonly skillCount: number;
    readonly toolCount: number;
    readonly skills: readonly OutboundSkillView[];
    /** The remote AgentCard's advertised version (absent when unknown). */
    readonly agentVersion?: string;
    readonly lastError?: string;
    readonly lastCardAt?: string;
}
/** Creator input for an inbound server instance. */
export interface InboundCreateInput {
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly endpointPath?: string;
    /** Preset id; absent = the deployment default. Skills derive from it. */
    readonly preset?: string;
    /** Session working directory (workspace) for this instance; absent = deployment default. */
    readonly cwd?: string;
    readonly authTokenEnv?: string;
    /** Allow the optional trace extension on this instance. */
    readonly trace?: boolean;
    readonly enabled?: boolean;
}
/** Creator input for an outbound server instance. */
export interface OutboundCreateInput {
    readonly id?: string;
    readonly name: string;
    readonly agentCardUrl: string;
    readonly bearerTokenEnv?: string;
    readonly preset?: string;
    readonly enabled?: boolean;
    readonly timeoutMs?: number;
    readonly disabledSkills?: readonly string[];
    readonly skillOverrides?: Readonly<Record<string, {
        readonly name?: string;
        readonly description?: string;
    }>>;
}
/** One outbound skill row shown in the per-skill controls. */
export interface OutboundSkillView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly enabled: boolean;
}
/** One page of task records for the dashboard. */
export interface TaskListQuery {
    readonly limit?: number;
    readonly offset?: number;
    readonly state?: string;
    readonly contextId?: string;
    readonly serverId?: string;
}
export interface TaskListPage {
    readonly tasks: readonly unknown[];
    readonly total: number;
    readonly nextOffset: number | null;
}
/** The implementation the facade delegates to (owned by the plugin assembly). */
export interface A2AServiceImpl {
    status(): unknown;
    /** Agent-preset roster for the GUI pickers. */
    presets(): Promise<PresetView[]>;
    listInboundServers(): InboundServerView[];
    createInboundServer(input: InboundCreateInput): Promise<OpResult>;
    removeInboundServer(id: string): Promise<OpResult>;
    /** Workspace registry view merged with publish state (manifest sync). */
    listWorkspaces(): unknown[];
    /** Publish a workspace (create an inbound instance bound to its path). */
    publishWorkspace(path: string, preset?: string): Promise<OpResult>;
    /** Unpublish a workspace instance by id. */
    unpublishWorkspace(id: string): Promise<OpResult>;
    /** Re-sync workspaces from `.dsh/a2a.yml` manifests (file overrides settings). */
    rescanWorkspaces(): Promise<OpResult>;
    setInboundServerEnabled(id: string, enabled: boolean): Promise<OpResult>;
    updateInboundServer(id: string, patch: {
        name?: string;
        description?: string;
        version?: string;
        endpointPath?: string;
        preset?: string;
        cwd?: string;
        authTokenEnv?: string;
        trace?: boolean;
    }): Promise<OpResult>;
    /** Set (or clear, when token is undefined) an inbound instance's bearer token. */
    setInboundAuth(id: string, token: string | undefined): Promise<OpResult>;
    /** Read an inbound instance's current AgentCard (dashboard viewer). */
    agentCard(id: string): unknown;
    /** Send one loopback test message through an inbound instance. */
    sendTestMessage(id: string, input: {
        readonly text: string;
        readonly contextId?: string;
        readonly skill?: string;
    }): Promise<unknown>;
    listOutboundServers(): OutboundServerView[];
    createOutboundServer(input: OutboundCreateInput): Promise<OpResult>;
    removeOutboundServer(id: string): Promise<OpResult>;
    setOutboundServerEnabled(id: string, enabled: boolean): Promise<OpResult>;
    refreshOutboundServer(id: string): Promise<OpResult>;
    /** Set (or clear, when token is undefined) an outbound instance's bearer token. */
    setOutboundAuth(id: string, token: string | undefined): Promise<OpResult>;
    /** Read a remote AgentCard for the two-phase add preview (no state change). */
    discoverOutbound(url: string, bearerToken?: string): Promise<OpResult & {
        readonly preview?: unknown;
    }>;
    /** Edit an outbound instance's name/preset/timeout/skill selection. */
    updateOutboundServer(id: string, patch: {
        readonly name?: string;
        readonly preset?: string;
        readonly timeoutMs?: number;
        readonly disabledSkills?: readonly string[];
        readonly skillOverrides?: Readonly<Record<string, {
            readonly name?: string;
            readonly description?: string;
        }>>;
    }): Promise<OpResult>;
    getTask(taskId: string): unknown;
    listTasks(query?: TaskListQuery): TaskListPage;
    cancelTask(taskId: string): Promise<OpResult>;
    /** Aggregate session views (live observations + task-store derivation). */
    listSessions(): SessionView[];
    /** Cancel every non-terminal task of one context (session stays open). */
    cancelSessionTasks(contextId: string, serverId?: string): Promise<OpResult>;
    /**
     * Cancel the context's active tasks, dispose its live session handle(s) and
     * drop them from the pools. The next task on the same contextId re-opens a
     * fresh handle (close is a resource release, not a conversation tombstone).
     */
    closeSession(contextId: string, serverId?: string): Promise<OpResult>;
    /** Derived conversation messages for one live context session. */
    sessionMessages(contextId: string, serverId?: string): readonly unknown[];
    metrics(): unknown;
    inbounds(): unknown;
    closeInbound(peerId: string): Promise<OpResult>;
}
/** The service other plugins read as `ctx.a2a`. */
export declare class A2AService extends Service {
    private readonly impl;
    constructor(ctx: Context, impl: A2AServiceImpl);
    status(): unknown;
    presets(): Promise<PresetView[]>;
    listInboundServers(): InboundServerView[];
    createInboundServer(input: InboundCreateInput): Promise<OpResult>;
    removeInboundServer(id: string): Promise<OpResult>;
    listWorkspaces(): unknown[];
    publishWorkspace(path: string, preset?: string): Promise<OpResult>;
    unpublishWorkspace(id: string): Promise<OpResult>;
    rescanWorkspaces(): Promise<OpResult>;
    setInboundServerEnabled(id: string, enabled: boolean): Promise<OpResult>;
    updateInboundServer(id: string, patch: {
        name?: string;
        description?: string;
        version?: string;
        endpointPath?: string;
        preset?: string;
        authTokenEnv?: string;
        trace?: boolean;
    }): Promise<OpResult>;
    setInboundAuth(id: string, token: string | undefined): Promise<OpResult>;
    agentCard(id: string): unknown;
    sendTestMessage(id: string, input: {
        readonly text: string;
        readonly contextId?: string;
        readonly skill?: string;
    }): Promise<unknown>;
    listOutboundServers(): OutboundServerView[];
    createOutboundServer(input: OutboundCreateInput): Promise<OpResult>;
    removeOutboundServer(id: string): Promise<OpResult>;
    setOutboundServerEnabled(id: string, enabled: boolean): Promise<OpResult>;
    refreshOutboundServer(id: string): Promise<OpResult>;
    setOutboundAuth(id: string, token: string | undefined): Promise<OpResult>;
    discoverOutbound(url: string, bearerToken?: string): Promise<OpResult & {
        readonly preview?: unknown;
    }>;
    updateOutboundServer(id: string, patch: {
        readonly name?: string;
        readonly preset?: string;
        readonly timeoutMs?: number;
        readonly disabledSkills?: readonly string[];
        readonly skillOverrides?: Readonly<Record<string, {
            readonly name?: string;
            readonly description?: string;
        }>>;
    }): Promise<OpResult>;
    getTask(taskId: string): unknown;
    listTasks(query?: TaskListQuery): TaskListPage;
    cancelTask(taskId: string): Promise<OpResult>;
    listSessions(): SessionView[];
    cancelSessionTasks(contextId: string, serverId?: string): Promise<OpResult>;
    closeSession(contextId: string, serverId?: string): Promise<OpResult>;
    sessionMessages(contextId: string, serverId?: string): readonly unknown[];
    metrics(): unknown;
    inbounds(): unknown;
    closeInbound(peerId: string): Promise<OpResult>;
}
//# sourceMappingURL=service.d.ts.map