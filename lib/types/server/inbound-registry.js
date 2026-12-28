/**
 * Inbound connection registry: which remote peers are talking to this DSH's
 * A2A server. Fed by the A2A server's `onInbound` hook (every JSON-RPC
 * request / SSE open), surfaced through the dashboard API, and disconnectable
 * (`closePeer` cancels the peer's active tasks and drops the record).
 * @module dsh-a2a/server/inbound-registry
 */
function newPeerId() {
    return `peer-${crypto.randomUUID()}`;
}
/** In-memory inbound peer registry. */
export class LiveInboundRegistry {
    peers = new Map();
    findBySource(source) {
        if (source === null)
            return undefined;
        for (const peer of this.peers.values()) {
            if (peer.source === source)
                return peer;
        }
        return undefined;
    }
    /** Observe one inbound event: method, source, task ids, streaming flag. */
    note(input) {
        const now = new Date().toISOString();
        const source = input.source ?? null;
        let peer = this.findBySource(source);
        if (peer === undefined) {
            peer = {
                id: newPeerId(),
                label: source ?? 'unknown',
                source,
                firstSeen: now,
                lastSeen: now,
                taskCount: 0,
                active: new Set(),
                streamingCount: 0,
            };
            this.peers.set(peer.id, peer);
        }
        peer.lastSeen = now;
        peer.taskCount += input.taskIds.length;
        for (const id of input.taskIds)
            peer.active.add(id);
        if (input.streaming)
            peer.streamingCount += 1;
    }
    /** A task settled: drop it from every peer's active set. */
    settle(taskId) {
        for (const peer of this.peers.values()) {
            if (peer.active.delete(taskId))
                peer.lastSeen = new Date().toISOString();
        }
    }
    /** Decrement streaming count when an SSE connection closes. */
    endStream(source) {
        const peer = this.findBySource(source ?? null);
        if (peer !== undefined && peer.streamingCount > 0) {
            peer.streamingCount -= 1;
            peer.lastSeen = new Date().toISOString();
        }
    }
    list() {
        return [...this.peers.values()].map((p) => ({
            id: p.id,
            label: p.label,
            source: p.source,
            firstSeen: p.firstSeen,
            lastSeen: p.lastSeen,
            taskCount: p.taskCount,
            activeTaskIds: [...p.active],
            streaming: p.streamingCount > 0,
        })).sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
    }
    closePeer(peerId) {
        const peer = this.peers.get(peerId);
        if (peer === undefined)
            return { ok: false, message: `inbound peer ${peerId} not found` };
        this.peers.delete(peerId);
        return { ok: true, message: `inbound peer ${peer.label} closed` };
    }
    activeTasksOf(peerId) {
        return [...(this.peers.get(peerId)?.active ?? [])];
    }
}
//# sourceMappingURL=inbound-registry.js.map