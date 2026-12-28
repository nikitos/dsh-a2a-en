/**
 * Agent2Agent (A2A) Protocol v1.0.1 — types, JSON-RPC methods, task states,
 * error codes and JSON serialization, transcribed from the official
 * `a2aproject/A2A` specification (Apache-2.0), cross-checked against
 * `specification/a2a.proto` and `docs/specification.md` (JSON-RPC binding,
 * ADR-001 ProtoJSON). This file is the plugin's single source of protocol
 * truth for the JSON-RPC over HTTP binding. Other bindings (gRPC, REST) are
 * not provided.
 * @module dsh-a2a/protocol
 */
/** Task lifecycle states (spec `TaskState`; JSON = SCREAMING_SNAKE_CASE per ADR-001). */
export var TaskState;
(function (TaskState) {
    TaskState["SUBMITTED"] = "TASK_STATE_SUBMITTED";
    TaskState["WORKING"] = "TASK_STATE_WORKING";
    TaskState["INPUT_REQUIRED"] = "TASK_STATE_INPUT_REQUIRED";
    TaskState["AUTH_REQUIRED"] = "TASK_STATE_AUTH_REQUIRED";
    TaskState["COMPLETED"] = "TASK_STATE_COMPLETED";
    TaskState["FAILED"] = "TASK_STATE_FAILED";
    TaskState["CANCELED"] = "TASK_STATE_CANCELED";
    TaskState["REJECTED"] = "TASK_STATE_REJECTED";
})(TaskState || (TaskState = {}));
/** States that settle a task; a settled task no longer transitions. */
export const TERMINAL_STATES = new Set([
    TaskState.COMPLETED,
    TaskState.FAILED,
    TaskState.CANCELED,
    TaskState.REJECTED,
]);
/** Interrupted (non-terminal, still owed) states. */
export const INTERRUPTED_STATES = new Set([
    TaskState.INPUT_REQUIRED,
    TaskState.AUTH_REQUIRED,
]);
/** @returns whether the state settles the task. */
export function isTerminal(state) {
    return TERMINAL_STATES.has(state);
}
/** Message sender role (spec `Role`; JSON = `ROLE_*` per ADR-001). */
export var Role;
(function (Role) {
    Role["USER"] = "ROLE_USER";
    Role["AGENT"] = "ROLE_AGENT";
})(Role || (Role = {}));
// ── JSON-RPC error codes (spec §error codes + §9.5) ───────────────────────
/** JSON-RPC + A2A error codes. */
export const A2A_ERROR_CODES = {
    PARSE_ERROR: -32700,
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    TASK_NOT_FOUND: -32001,
    TASK_CANCEL_NOT_ALLOWED: -32002,
    PUSH_NOTIFICATION_NOT_SUPPORTED: -32003,
    UNSUPPORTED_OPERATION: -32004,
    CONTENT_TYPE_NOT_SUPPORTED: -32005,
    STREAMING_NOT_SUPPORTED: -32006,
    VERSION_NOT_SUPPORTED: -32007,
    INVALID_AGENT_RESPONSE: -32008,
};
/** A2A v1.0 JSON-RPC method names (spec §5.3 Method Mapping Reference). */
export const A2A_METHODS = {
    sendMessage: 'SendMessage',
    sendStreamingMessage: 'SendStreamingMessage',
    getTask: 'GetTask',
    listTasks: 'ListTasks',
    cancelTask: 'CancelTask',
    subscribeToTask: 'SubscribeToTask',
    createTaskPushNotificationConfig: 'CreateTaskPushNotificationConfig',
    getTaskPushNotificationConfig: 'GetTaskPushNotificationConfig',
    listTaskPushNotificationConfigs: 'ListTaskPushNotificationConfigs',
    deleteTaskPushNotificationConfig: 'DeleteTaskPushNotificationConfig',
    getExtendedAgentCard: 'GetExtendedAgentCard',
};
/** The A2A protocol version this plugin implements (header + interface). */
export const PROTOCOL_VERSION = '1.0';
/** HTTP header used to request and acknowledge A2A extensions. */
export const A2A_EXTENSIONS_HEADER = 'A2A-Extensions';
/** The well-known AgentCard content type (spec §14.1). */
export const A2A_JSON_MEDIA_TYPE = 'application/a2a+json';
/**
 * Read a message's text parts as a single string (model-facing convenience).
 * File parts render as their URL/name; data parts as JSON.
 */
export function partsToText(parts) {
    if (!parts)
        return '';
    return parts
        .map((p) => {
        if ('text' in p && p.text)
            return p.text;
        if ('data' in p && p.data !== undefined)
            return JSON.stringify(p.data);
        if ('raw' in p || 'url' in p || 'filename' in p) {
            const f = p;
            return f.url ?? `[file ${f.filename ?? f.mediaType ?? 'binary'}]`;
        }
        return '';
    })
        .filter(Boolean)
        .join('\n');
}
//# sourceMappingURL=protocol.js.map