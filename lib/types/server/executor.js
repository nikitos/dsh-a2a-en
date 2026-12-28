/**
 * Executor abstraction for inbound tasks: an executor turns one task into
 * output parts while reporting status and artifact updates. The registry is
 * INTERNAL (built by the plugin from config) — public registration was cut:
 * there is no external caller yet, so the seam stays an interface with two
 * built-in implementations (session, subagent).
 * @module dsh-a2a/server/executor
 */
/**
 * Skill → executor resolution. The subagent executor is absent on
 * compositions without the subagent seam; resolving a skill bound to a
 * missing kind fails loudly with a readable message.
 */
export class ExecutorSet {
    bySkill;
    session;
    subagent;
    constructor(bySkill, session, subagent) {
        this.bySkill = bySkill;
        this.session = session;
        this.subagent = subagent;
    }
    resolve(skill) {
        const kind = this.bySkill[skill] ?? 'session';
        if (kind === 'session')
            return this.session;
        const subagent = this.subagent;
        if (subagent === undefined) {
            throw new Error(`a2a: skill "${skill}" is bound to the subagent executor but no subagent seam is mounted`);
        }
        return subagent;
    }
    async disposeAll() {
        await this.session.disposeAll?.();
        await this.subagent?.disposeAll?.();
    }
}
//# sourceMappingURL=executor.js.map