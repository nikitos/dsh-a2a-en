/**
 * Structured observability for the A2A plugin: process-local counters plus a
 * bounded audit ring. Metrics answer "how many / how long / how many failed";
 * audit answers "who called what and what happened". Both are exposed through
 * the dashboard API and `ctx.a2a`; they are intentionally not a metrics backend
 * or a durable audit log.
 * @module dsh-a2a/server/metrics
 */
import { TaskState } from "../protocol.js";
function emptyServer() {
    return {
        requests: 0,
        authFailures: 0,
        tasksCreated: 0,
        tasksCompleted: 0,
        tasksFailed: 0,
        tasksCanceled: 0,
        tasksInterrupted: 0,
        taskDurationMs: 0,
        outboundCalls: 0,
        outboundErrors: 0,
        outboundDurationMs: 0,
    };
}
/** Process-local metrics and audit collector. */
export class A2aMetrics {
    startedAt = new Date();
    servers = new Map();
    auditRing = [];
    maxAudit;
    totalRequests = 0;
    totalAuthFailures = 0;
    totalTasks = 0;
    totalCompleted = 0;
    totalFailed = 0;
    totalCanceled = 0;
    totalInterrupted = 0;
    totalTaskDuration = 0;
    maxTaskDuration = 0;
    totalOutboundCalls = 0;
    totalOutboundErrors = 0;
    totalOutboundDuration = 0;
    constructor(maxAudit = 200) {
        this.maxAudit = maxAudit;
    }
    server(serverId) {
        if (serverId === undefined)
            return undefined;
        let metrics = this.servers.get(serverId);
        if (metrics === undefined) {
            metrics = emptyServer();
            this.servers.set(serverId, metrics);
        }
        return metrics;
    }
    recordRequest(serverId, method, source) {
        this.totalRequests += 1;
        const server = this.server(serverId);
        if (server !== undefined)
            server.requests += 1;
        this.recordAudit({ kind: 'inbound.request', ...(serverId !== undefined ? { serverId } : {}), method, ...(source !== undefined ? { source } : {}) });
    }
    recordAuthFailure(serverId, method, source) {
        this.totalAuthFailures += 1;
        const server = this.server(serverId);
        if (server !== undefined)
            server.authFailures += 1;
        this.recordAudit({ kind: 'inbound.auth.failure', ...(serverId !== undefined ? { serverId } : {}), method, ...(source !== undefined ? { source } : {}) });
    }
    recordTaskCreated(serverId, taskId) {
        this.totalTasks += 1;
        const server = this.server(serverId);
        if (server !== undefined)
            server.tasksCreated += 1;
        this.recordAudit({ kind: 'task.created', ...(serverId !== undefined ? { serverId } : {}), taskId });
    }
    recordTaskSettled(serverId, taskId, state, durationMs) {
        const server = this.server(serverId);
        if (server !== undefined) {
            if (state === TaskState.COMPLETED)
                server.tasksCompleted += 1;
            else if (state === TaskState.FAILED)
                server.tasksFailed += 1;
            else if (state === TaskState.CANCELED)
                server.tasksCanceled += 1;
            else if (state === TaskState.INPUT_REQUIRED || state === TaskState.AUTH_REQUIRED)
                server.tasksInterrupted += 1;
            server.taskDurationMs += durationMs;
        }
        if (state === TaskState.COMPLETED)
            this.totalCompleted += 1;
        else if (state === TaskState.FAILED)
            this.totalFailed += 1;
        else if (state === TaskState.CANCELED)
            this.totalCanceled += 1;
        else if (state === TaskState.INPUT_REQUIRED || state === TaskState.AUTH_REQUIRED)
            this.totalInterrupted += 1;
        this.totalTaskDuration += durationMs;
        this.maxTaskDuration = Math.max(this.maxTaskDuration, durationMs);
        this.recordAudit({ kind: 'task.settled', ...(serverId !== undefined ? { serverId } : {}), taskId, detail: `${state} in ${durationMs}ms` });
    }
    recordOutbound(serverId, skill, ok, durationMs, error) {
        this.totalOutboundCalls += 1;
        this.totalOutboundDuration += durationMs;
        if (!ok)
            this.totalOutboundErrors += 1;
        const server = this.server(serverId);
        if (server !== undefined) {
            server.outboundCalls += 1;
            server.outboundDurationMs += durationMs;
            if (!ok)
                server.outboundErrors += 1;
        }
        this.recordAudit({
            kind: ok ? 'outbound.call' : 'outbound.error',
            ...(serverId !== undefined ? { serverId } : {}),
            detail: `${skill} in ${durationMs}ms${error !== undefined ? `: ${error}` : ''}`,
        });
    }
    recordAudit(event) {
        this.auditRing.push({ at: new Date().toISOString(), ...event });
        if (this.auditRing.length > this.maxAudit)
            this.auditRing.splice(0, this.auditRing.length - this.maxAudit);
    }
    snapshot() {
        const settled = this.totalCompleted + this.totalFailed + this.totalCanceled + this.totalInterrupted;
        return {
            startedAt: this.startedAt.toISOString(),
            uptimeMs: Date.now() - this.startedAt.getTime(),
            requests: this.totalRequests,
            authFailures: this.totalAuthFailures,
            tasks: {
                created: this.totalTasks,
                completed: this.totalCompleted,
                failed: this.totalFailed,
                canceled: this.totalCanceled,
                interrupted: this.totalInterrupted,
                avgDurationMs: settled === 0 ? 0 : Math.round(this.totalTaskDuration / settled),
                maxDurationMs: this.maxTaskDuration,
            },
            outbound: {
                calls: this.totalOutboundCalls,
                errors: this.totalOutboundErrors,
                avgDurationMs: this.totalOutboundCalls === 0 ? 0 : Math.round(this.totalOutboundDuration / this.totalOutboundCalls),
            },
            byServer: Object.fromEntries([...this.servers.entries()].map(([id, value]) => [id, { ...value }])),
            audit: [...this.auditRing],
        };
    }
}
//# sourceMappingURL=metrics.js.map