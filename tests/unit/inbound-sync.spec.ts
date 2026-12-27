/**
 * Workspace manifest sync: `.dsh/a2a.yml` creates/updates inbound instances,
 * file fields override settings, `enabled: false` disables.
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboundServerManager, DomainInboundStore, type InboundManagerHost, type WorkspaceListLike } from '../../src/servers/inbound-manager.ts'
import { MemoryTaskStore } from '../../src/server/store.ts'

class FakeTable {
  private readonly map = new Map<string, string>()
  get(key: string): string | undefined { return this.map.get(key) }
  async put(key: string, value: string): Promise<void> { this.map.set(key, value) }
  async remove(key: string): Promise<void> { this.map.delete(key) }
  *entries(): IterableIterator<[string, string]> { yield* this.map.entries() }
}

async function makeWorkspace(root: string, name: string, manifest?: string): Promise<string> {
  const path = join(root, name)
  await mkdir(join(path, '.dsh'), { recursive: true })
  if (manifest !== undefined) await writeFile(join(path, '.dsh', 'a2a.yml'), manifest, 'utf8')
  return path
}

function fakeHost(root: string, registry: WorkspaceListLike, logger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> }): InboundManagerHost {
  return {
    ctx: { reflect: { get: () => undefined }, get: () => undefined } as never,
    webServer: { register: () => () => {} },
    tasks: new MemoryTaskStore(),
    logger,
    workspaceRegistry: registry,
    sessionCwd: root,
    defaultBaseUrl: 'http://127.0.0.1:3000',
    subagentProvider: 'in-process',
    inboundTrace: false,
    newId: (() => { let n = 0; return () => String(++n).padStart(8, '0') })(),
  }
}

describe('syncWorkspaces', () => {
  let root: string
  let logger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> }
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'a2a-sync-'))
    logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() }
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  async function setup(paths: { id: string; path: string; title: string }[]) {
    const registry: WorkspaceListLike = { list: () => paths }
    return new InboundServerManager(fakeHost(root, registry, logger), new DomainInboundStore(new FakeTable()))
  }

  it('creates an instance from a manifest with deterministic id', async () => {
    const ws = await makeWorkspace(root, 'support', ['name: Support Agent', 'preset: standard', 'authTokenEnv: A2A_SUPPORT_TOKEN'].join('\n'))
    const manager = await setup([{ id: 'ws1', path: ws, title: 'support' }])
    await manager.syncWorkspaces()
    const live = manager.list()
    expect(live).toHaveLength(1)
    expect(live[0]!.id).toBe('ws-support')
    expect(live[0]!.record.cwd).toBe(ws)
    expect(live[0]!.record.preset).toBe('standard')
    expect(live[0]!.record.authTokenEnv).toBe('A2A_SUPPORT_TOKEN')
  })

  it('is idempotent and applies manifest overrides on rescan', async () => {
    const ws = await makeWorkspace(root, 'ops', 'name: Ops\npreset: standard\n')
    const manager = await setup([{ id: 'ws2', path: ws, title: 'ops' }])
    await manager.syncWorkspaces()
    await manager.syncWorkspaces()
    expect(manager.list()).toHaveLength(1)
    await writeFile(join(ws, '.dsh', 'a2a.yml'), 'name: Ops Renamed\npreset: ptc\n', 'utf8')
    await manager.syncWorkspaces()
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0]!.record.name).toBe('Ops Renamed')
    expect(manager.list()[0]!.record.preset).toBe('ptc')
  })

  it('disables the instance when the manifest sets enabled: false', async () => {
    const ws = await makeWorkspace(root, 'quiet', 'name: Quiet\nenabled: false\n')
    const manager = await setup([{ id: 'ws3', path: ws, title: 'quiet' }])
    await manager.syncWorkspaces()
    expect(manager.list()).toHaveLength(1)
    expect(manager.list()[0]!.record.enabled).toBe(false)
  })

  it('ignores workspaces without a manifest', async () => {
    const ws = await makeWorkspace(root, 'plain')
    const manager = await setup([{ id: 'ws4', path: ws, title: 'plain' }])
    await manager.syncWorkspaces()
    expect(manager.list()).toHaveLength(0)
  })

  it('lists workspaces with manifest and publish state', async () => {
    const ws = await makeWorkspace(root, 'listed', 'name: Listed\n')
    const manager = await setup([{ id: 'ws5', path: ws, title: 'listed' }])
    await manager.syncWorkspaces()
    const rows = manager.listWorkspaces()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.hasManifest).toBe(true)
    expect(rows[0]!.instanceId).toBe('ws-listed')
  })
})
