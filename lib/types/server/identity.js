/**
 * Service identity: the inbound AgentCard's name/description/version,
 * editable at runtime from the GUI dashboard and persisted in the `a2a`
 * domain's `identity` table. Skills stay derived from the live tool registry
 * (the "card derives from ctx.tools" design); identity editing builds a fresh
 * card preserving the endpoint URL and swaps it onto the server, so routes
 * and the facade see the new value immediately.
 * @module dsh-a2a/server/identity
 */
import { buildCard } from "./card.js";
const IDENTITY_KEY = 'service';
function decode(raw) {
    if (raw === undefined)
        return undefined;
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed.name !== 'string' || typeof parsed.description !== 'string' || typeof parsed.version !== 'string') {
            return undefined;
        }
        return { name: parsed.name, description: parsed.description, version: parsed.version };
    }
    catch {
        return undefined;
    }
}
function encode(value) {
    return JSON.stringify(value);
}
/** Read the persisted identity (undefined when never configured). */
export function readIdentity(domain) {
    return decode(domain.identity.get(IDENTITY_KEY));
}
/** Persist a new identity (fire-and-forget like the task store writes). */
export function writeIdentity(domain, identity) {
    void domain.identity.put(IDENTITY_KEY, encode(identity)).catch((err) => {
        throw new Error(`a2a: identity persistence failed: ${String(err)}`);
    });
}
/**
 * Build the AgentCard options for a given base URL/path and the override
 * identity. `identity` (persisted) wins over the composition `defaults`; when
 * no identity is stored, the composition defaults stand.
 */
export function cardOptionsFor(baseUrl, endpointPath, defaults, identity, skills, authToken) {
    return {
        baseUrl,
        endpointPath,
        name: identity?.name ?? defaults.name,
        description: identity?.description ?? defaults.description,
        version: identity?.version ?? defaults.version,
        skills,
        ...(authToken !== undefined ? { authToken } : {}),
    };
}
/**
 * Build a fresh AgentCard from an existing one plus a new identity and skill
 * list, preserving the endpoint URL (baseUrl/path) and security scheme.
 */
export function rebuildCardWithIdentity(card, identity, skills) {
    return buildCard({
        baseUrl: endpointBaseOf(card),
        endpointPath: endpointPathOf(card),
        name: identity.name,
        description: identity.description,
        version: identity.version,
        skills,
        // Preserve the advertised scheme; buildCard only uses the presence (never
        // the value) to declare securitySchemes.
        ...(card.securitySchemes !== undefined ? { authToken: 'preserved-scheme' } : {}),
    });
}
function endpointBaseOf(card) {
    const url = card.supportedInterfaces?.[0]?.url;
    if (!url)
        return 'http://127.0.0.1';
    return url.replace(/\/[^/]*$/, '');
}
function endpointPathOf(card) {
    const url = card.supportedInterfaces?.[0]?.url;
    if (!url)
        return '/a2a';
    try {
        return new URL(url).pathname;
    }
    catch {
        return '/a2a';
    }
}
//# sourceMappingURL=identity.js.map