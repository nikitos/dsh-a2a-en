/**
 * A2A settings dashboard — browser half.
 *
 * Registers one `settings.section` ("A2A Connections") managing the multi-instance
 * A2A composition across three tabs: inbound server instances (create/edit,
 * each with its own agent preset — skills derive automatically — and an
 * required bearer token), outbound server connections (two-phase
 * discover→connect, auth, preset, timeout), and connection/session/task
 * activity (per-context session monitoring with cancel/close).
 *
 * Styling lives in dashboard.css.ts, built entirely on the product's
 * `--dsw-alias-*` design tokens with `@container` responsiveness. All data and
 * controls sit behind the host's loopback-only `/a2a/api` route; this half is
 * a thin read/write client with no protocol knowledge.
 * @module dsh-a2a/client
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client';
import { type ReactElement } from 'react';
import { type TaskRecordView } from './task-row.ts';
/** Services this plugin needs from the client runtime. */
export declare const inject: string[];
export declare function apply(ctx: ClientContext): void;
/** Wire types — mirror the host's src/api.ts + src/service.ts views. */
export interface SkillView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
}
export interface InboundServerView {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly endpointPath: string;
    readonly preset?: string;
    readonly cwd?: string;
    readonly authTokenEnv?: string;
    readonly cardPath: string;
    readonly cardUrl?: string;
    readonly enabled: boolean;
    readonly trace: boolean;
    readonly skills: readonly SkillView[];
}
export interface OutboundSkillView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly enabled: boolean;
}
export interface OutboundServerView {
    readonly id: string;
    readonly name: string;
    readonly agentCardUrl: string;
    readonly preset?: string;
    readonly enabled: boolean;
    readonly timeoutMs: number;
    readonly state: string;
    readonly skillCount: number;
    readonly toolCount: number;
    readonly skills: readonly OutboundSkillView[];
    /** The remote AgentCard's advertised version (absent when unknown). */
    readonly agentVersion?: string;
    readonly lastError?: string;
    readonly lastCardAt?: string;
}
export interface PresetView {
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    /** Whether this preset is the deployment default when none is named. */
    readonly isDefault?: boolean;
}
export interface ApiSnapshot {
    /** Installed plugin version (also present when the update check has not run). */
    readonly version: string;
    readonly inbounds: readonly InboundServerView[];
    readonly outbounds: readonly OutboundServerView[];
    readonly tasks: readonly TaskRecordView[];
    readonly taskTotal: number;
    readonly taskNextOffset: number | null;
    readonly peers: readonly InboundPeerView[];
    readonly sessions: readonly SessionView[];
    readonly metrics: MetricsSnapshot;
}
export interface MetricsSnapshot {
    readonly requests: number;
    readonly authFailures: number;
    readonly tasks: {
        readonly created: number;
        readonly completed: number;
        readonly failed: number;
        readonly canceled: number;
        readonly interrupted: number;
        readonly avgDurationMs: number;
        readonly maxDurationMs: number;
    };
    readonly outbound: {
        readonly calls: number;
        readonly errors: number;
        readonly avgDurationMs: number;
    };
    readonly audit: readonly AuditEvent[];
}
export interface AuditEvent {
    readonly at: string;
    readonly kind: string;
    readonly serverId?: string;
    readonly taskId?: string;
    readonly method?: string;
    readonly source?: string;
    readonly detail?: string;
}
/** The host's update-check answer is exported by `./update-status.ts`. */
export type { UpdateInfo } from './update-status.ts';
interface InboundPeerView {
    readonly id: string;
    readonly label: string;
    readonly source?: string | null;
    readonly firstSeen?: string;
    readonly lastSeen?: string;
    readonly taskCount: number;
    readonly activeTaskIds: readonly string[];
    readonly streaming: boolean;
}
/** One aggregated inbound session row (mirrors the host SessionView). */
interface SessionView {
    readonly contextId: string;
    readonly sessionId: string;
    readonly serverId?: string;
    readonly serverName?: string;
    readonly preset?: string;
    readonly status: string;
    readonly taskCount: number;
    readonly activeCount: number;
    readonly firstSeen: string;
    readonly lastSeen: string;
    readonly streaming: boolean;
    readonly live: boolean;
}
export interface WorkspaceView {
    readonly id: string;
    readonly path: string;
    readonly title: string;
    readonly hasManifest: boolean;
    readonly instanceId?: string;
    readonly enabled?: boolean;
    readonly preset?: string;
    readonly authTokenEnv?: string;
}
type SectionProps = PropsRuntime<'settings.section'>;
export declare function A2aSection(_props: SectionProps): ReactElement;
//# sourceMappingURL=index.d.ts.map