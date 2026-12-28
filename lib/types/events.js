/**
 * The `a2a/*` event domain and the `ctx.a2a` service key. P0 ships exactly one
 * event — `a2a/inbound-task`, the policy seam — so the governance story has a
 * real built-in consumer (skill gate + audit) and third-party plugins can hang
 * approval-style policy on inbound tasks. Further events are deferred until a
 * consumer exists (see design §4).
 * @module dsh-a2a/events
 */
export {};
//# sourceMappingURL=events.js.map