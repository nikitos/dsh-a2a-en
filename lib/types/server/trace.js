/**
 * Optional inbound trace extension: discoverable through AgentCard
 * `capabilities.extensions` and activated per request with `A2A-Extensions`.
 * Trace data is metadata only — never an artifact, never history, never the
 * model-facing result. This module owns the URI, schema types, redaction and
 * size bounds.
 * @module dsh-a2a/server/trace
 */
/** Stable extension URI; a breaking schema change needs a new URI. */
export const TRACE_EXTENSION_URI = 'https://github.com/hanphone/dsh-a2a/blob/main/docs/extensions/dsh-trace/v1.md';
/** Per-task trace bounds. The extension spec documents both. */
export const TRACE_MAX_CALLS = 64;
export const TRACE_MAX_PREVIEW_CHARS = 200;
/** AgentCard declaration for this extension. */
export function traceExtension() {
    return {
        uri: TRACE_EXTENSION_URI,
        description: 'Optional tool-call trace metadata. Disabled unless the client activates this extension.',
        required: false,
        params: {
            carrier: 'metadata',
            default: 'off',
            args: 'redacted-preview',
            maxCalls: TRACE_MAX_CALLS,
        },
    };
}
/** Append one call to a bounded summary. */
export function appendTrace(summary, call) {
    const calls = [...(summary?.calls ?? []), call];
    const truncated = summary?.truncated === true || calls.length > TRACE_MAX_CALLS;
    return {
        calls: truncated ? calls.slice(-TRACE_MAX_CALLS) : calls,
        ...(truncated ? { truncated: true } : {}),
    };
}
const SECRET_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential|private[-_]?key/i;
/**
 * Redact and truncate a raw tool-argument JSON string for presentation.
 * Unparseable arguments are replaced wholesale so a malformed secret cannot
 * leak through a best-effort text slice.
 */
export function previewArguments(raw, limit = TRACE_MAX_PREVIEW_CHARS) {
    if (typeof raw !== 'string' || raw.length === 0)
        return undefined;
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch {
        return '[unparseable arguments]';
    }
    let text;
    try {
        text = JSON.stringify(redact(value, 0));
    }
    catch {
        return '[unrenderable arguments]';
    }
    return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}
function redact(value, depth) {
    if (depth > 6)
        return '[depth-limit]';
    if (Array.isArray(value))
        return value.map((item) => redact(item, depth + 1));
    if (value !== null && typeof value === 'object') {
        const out = {};
        for (const [key, item] of Object.entries(value)) {
            out[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(item, depth + 1);
        }
        return out;
    }
    if (typeof value === 'string' && value.length > 120)
        return `${value.slice(0, 119)}…`;
    return value;
}
//# sourceMappingURL=trace.js.map