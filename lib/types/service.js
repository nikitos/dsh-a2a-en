/**
 * The `ctx.a2a` service facade: the thin read/control surface commands, the
 * GUI API, and other plugins use. Registered as a Cordis Service so the key
 * disappears with the plugin fiber.
 * @module dsh-a2a/service
 */
import { Service } from '@deepseek-ai/cordis';
/** The service other plugins read as `ctx.a2a`. */
export class A2AService extends Service {
    impl;
    constructor(ctx, impl) {
        super(ctx, 'a2a');
        this.impl = impl;
    }
    status() {
        return this.impl.status();
    }
    async presets() {
        return this.impl.presets();
    }
    listInboundServers() {
        return this.impl.listInboundServers();
    }
    async createInboundServer(input) {
        return this.impl.createInboundServer(input);
    }
    async removeInboundServer(id) {
        return this.impl.removeInboundServer(id);
    }
    listWorkspaces() {
        return this.impl.listWorkspaces();
    }
    async publishWorkspace(path, preset) {
        return this.impl.publishWorkspace(path, preset);
    }
    async unpublishWorkspace(id) {
        return this.impl.unpublishWorkspace(id);
    }
    async rescanWorkspaces() {
        return this.impl.rescanWorkspaces();
    }
    async setInboundServerEnabled(id, enabled) {
        return this.impl.setInboundServerEnabled(id, enabled);
    }
    async updateInboundServer(id, patch) {
        return this.impl.updateInboundServer(id, patch);
    }
    async setInboundAuth(id, token) {
        return this.impl.setInboundAuth(id, token);
    }
    agentCard(id) {
        return this.impl.agentCard(id);
    }
    async sendTestMessage(id, input) {
        return this.impl.sendTestMessage(id, input);
    }
    listOutboundServers() {
        return this.impl.listOutboundServers();
    }
    async createOutboundServer(input) {
        return this.impl.createOutboundServer(input);
    }
    async removeOutboundServer(id) {
        return this.impl.removeOutboundServer(id);
    }
    async setOutboundServerEnabled(id, enabled) {
        return this.impl.setOutboundServerEnabled(id, enabled);
    }
    async refreshOutboundServer(id) {
        return this.impl.refreshOutboundServer(id);
    }
    async setOutboundAuth(id, token) {
        return this.impl.setOutboundAuth(id, token);
    }
    async discoverOutbound(url, bearerToken) {
        return this.impl.discoverOutbound(url, bearerToken);
    }
    async updateOutboundServer(id, patch) {
        return this.impl.updateOutboundServer(id, patch);
    }
    getTask(taskId) {
        return this.impl.getTask(taskId);
    }
    listTasks(query) {
        return this.impl.listTasks(query);
    }
    async cancelTask(taskId) {
        return this.impl.cancelTask(taskId);
    }
    listSessions() {
        return this.impl.listSessions();
    }
    async cancelSessionTasks(contextId, serverId) {
        return this.impl.cancelSessionTasks(contextId, serverId);
    }
    async closeSession(contextId, serverId) {
        return this.impl.closeSession(contextId, serverId);
    }
    sessionMessages(contextId, serverId) {
        return this.impl.sessionMessages(contextId, serverId);
    }
    metrics() {
        return this.impl.metrics();
    }
    inbounds() {
        return this.impl.inbounds();
    }
    async closeInbound(peerId) {
        return this.impl.closeInbound(peerId);
    }
}
//# sourceMappingURL=service.js.map