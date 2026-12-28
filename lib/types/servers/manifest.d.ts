/** One AgentSkill declared in a manifest. */
export interface ManifestSkill {
    readonly id: string;
    readonly name: string;
    readonly description?: string | undefined;
}
/** Parsed `.dsh/a2a.yml` — every field optional, overrides settings when present. */
export interface WorkspaceManifest {
    readonly name?: string | undefined;
    readonly description?: string | undefined;
    readonly version?: string | undefined;
    readonly preset?: string | undefined;
    readonly authTokenEnv?: string | undefined;
    readonly enabled?: boolean | undefined;
    readonly trace?: boolean | undefined;
    readonly endpointPath?: string | undefined;
    readonly skills?: readonly ManifestSkill[] | undefined;
}
/** Parse manifest text; returns `undefined` for an empty document, throws on invalid YAML or schema. */
export declare function parseWorkspaceManifest(text: string): WorkspaceManifest | undefined;
/** Read `<workspace>/.dsh/a2a.yml`; `undefined` when absent, throws on invalid content. */
export declare function readWorkspaceManifest(workspacePath: string): Promise<WorkspaceManifest | undefined>;
/** Deterministic inbound instance id for a workspace path (stable across reboots). */
export declare function workspaceInstanceId(workspacePath: string): string;
//# sourceMappingURL=manifest.d.ts.map