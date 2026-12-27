/**
 * Workspace A2A manifest: `.dsh/a2a.yml` inside a workspace.
 *
 * Presence of the file opts the workspace in for A2A publication. Every field
 * is optional and overrides the GUI/settings value for that instance; fields
 * left out fall back to the instance record or the deployment default. This
 * keeps the file as the higher-priority layer without forcing authors to
 * restate the whole instance.
 * @module dsh-a2a/servers/manifest
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'

/** One AgentSkill declared in a manifest. */
export interface ManifestSkill {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
}

/** Parsed `.dsh/a2a.yml` — every field optional, overrides settings when present. */
export interface WorkspaceManifest {
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly version?: string | undefined
  readonly preset?: string | undefined
  readonly authTokenEnv?: string | undefined
  readonly enabled?: boolean | undefined
  readonly trace?: boolean | undefined
  readonly endpointPath?: string | undefined
  readonly skills?: readonly ManifestSkill[] | undefined
}

const skillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
})

const manifestSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  version: z.string().min(1).optional(),
  preset: z.string().min(1).optional(),
  authTokenEnv: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  trace: z.boolean().optional(),
  endpointPath: z.string().min(1).optional(),
  skills: z.array(skillSchema).min(1).optional(),
}).strict()

/** Parse manifest text; returns `undefined` for an empty document, throws on invalid YAML or schema. */
export function parseWorkspaceManifest(text: string): WorkspaceManifest | undefined {
  const raw = parseYaml(text) as unknown
  if (raw === undefined || raw === null) return undefined
  return manifestSchema.parse(raw)
}

/** Read `<workspace>/.dsh/a2a.yml`; `undefined` when absent, throws on invalid content. */
export async function readWorkspaceManifest(workspacePath: string): Promise<WorkspaceManifest | undefined> {
  let text: string
  try {
    text = await readFile(join(workspacePath, '.dsh', 'a2a.yml'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
  return parseWorkspaceManifest(text)
}

/** Deterministic inbound instance id for a workspace path (stable across reboots). */
export function workspaceInstanceId(workspacePath: string): string {
  const base = workspacePath.replace(/\/$/, '').split('/').pop() ?? 'workspace'
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace'
  return `ws-${slug}`
}
