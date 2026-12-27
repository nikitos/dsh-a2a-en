/**
 * Workspace manifest parsing and sync: `.dsh/a2a.yml` overrides settings.
 */
import { describe, expect, it } from 'vitest'
import { parseWorkspaceManifest, workspaceInstanceId } from '../../src/servers/manifest.ts'

describe('parseWorkspaceManifest', () => {
  it('parses a full manifest', () => {
    const parsed = parseWorkspaceManifest([
      'name: Support Agent',
      'description: Answers questions',
      'version: 1.2.3',
      'preset: standard',
      'authTokenEnv: A2A_SUPPORT_TOKEN',
      'enabled: true',
      'skills:',
      '  - id: query-orders',
      '    name: Query orders',
      '    description: Look up an order',
    ].join('\n'))
    expect(parsed).toEqual({
      name: 'Support Agent',
      description: 'Answers questions',
      version: '1.2.3',
      preset: 'standard',
      authTokenEnv: 'A2A_SUPPORT_TOKEN',
      enabled: true,
      skills: [{ id: 'query-orders', name: 'Query orders', description: 'Look up an order' }],
    })
  })

  it('returns undefined for an empty document', () => {
    expect(parseWorkspaceManifest('')).toBeUndefined()
    expect(parseWorkspaceManifest('# only a comment\n')).toBeUndefined()
  })

  it('rejects unknown fields and wrong types', () => {
    expect(() => parseWorkspaceManifest('bogus: 1')).toThrow()
    expect(() => parseWorkspaceManifest('enabled: not-a-bool')).toThrow()
    expect(() => parseWorkspaceManifest('skills: []')).toThrow()
  })

  it('accepts a minimal manifest', () => {
    expect(parseWorkspaceManifest('preset: ptc')).toEqual({ preset: 'ptc' })
  })
})

describe('workspaceInstanceId', () => {
  it('is deterministic and URL-safe', () => {
    expect(workspaceInstanceId('/home/user/My Workspace/')).toBe('ws-my-workspace')
    expect(workspaceInstanceId('/home/user/My Workspace/')).toBe(workspaceInstanceId('/home/user/My Workspace'))
  })
})
