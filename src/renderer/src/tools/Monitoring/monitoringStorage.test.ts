import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MonitoringSecretsReplaceResult } from '@shared/api'
import {
  collectLegacyServerPasswords,
  hydrateMonitoringSnapshot,
  mergeMonitoringServerPasswords,
  resolvePrimaryLocationName,
  sanitizeMonitoringSnapshotForStorage,
  type MonitoringSnapshot
} from './monitoringStorage'

const STORAGE_KEY = 'monitoring-tool-v1'

function makeSnapshot(serverPassword: string): MonitoringSnapshot {
  return {
    objects: [
      {
        id: 'owl0101/',
        code: 'owl0101/',
        objectKind: 'auto',
        linkHost: '10.1.1.1',
        serverHost: '10.1.1.252',
        serverLogin: 'Operator',
        serverPassword,
        guardDevices: [
          {
            id: 7,
            type: 'ive50',
            address: '10.1.1.10',
            logicalAddress: 1,
            useRtuOverTcp: false,
            startRegister: 0,
            numRegisters: 64,
            login: 'device-user',
            password: 'device-secret',
            wellUid: 'well',
            wellBoreUid: 'bore'
          }
        ],
        devicesOnline: 1,
        devicesOnlineIds: [7]
      }
    ]
  }
}

function makeStorage(initial: Record<string, string>): {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
} {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    }
  }
}

describe('resolvePrimaryLocationName', () => {
  it('uses the most referenced parent', () => {
    expect(
      resolvePrimaryLocationName([
        { id: 1, localizedName: 'Месторождение', parentId: null },
        { id: 2, localizedName: 'Лебёдка', parentId: 1 },
        { id: 3, localizedName: 'Насос', parentId: 1 },
        { id: 4, localizedName: 'Кран', parentId: 9 }
      ])
    ).toBe('Месторождение')
  })

  it('uses the smallest id when no location has a parent', () => {
    expect(
      resolvePrimaryLocationName([
        { id: 30, localizedName: 'Насос', parentId: null },
        { id: 12, localizedName: 'Западно Усть Балыкское' },
        { id: 18, localizedName: 'Воронка', parentId: null }
      ])
    ).toBe('Западно Усть Балыкское')
  })
})

describe('sanitizeMonitoringSnapshotForStorage', () => {
  it('removes server and device passwords plus device credentials cache', () => {
    const safe = sanitizeMonitoringSnapshotForStorage(makeSnapshot('server-secret'))
    const serialized = JSON.stringify(safe)

    expect(safe.objects[0].serverPassword).toBe('')
    expect(safe.objects[0].guardDevices).toBeUndefined()
    expect(safe.objects[0].devicesOnline).toBeUndefined()
    expect(safe.objects[0].devicesOnlineIds).toBeUndefined()
    expect(serialized).not.toContain('server-secret')
    expect(serialized).not.toContain('device-secret')
    expect(serialized).not.toContain('device-user')
  })
})

describe('legacy server password helpers', () => {
  it('collects only object server passwords', () => {
    expect(collectLegacyServerPasswords(makeSnapshot('legacy-secret'))).toEqual({
      'owl0101/': 'legacy-secret'
    })
  })

  it('merges passwords by object id', () => {
    const merged = mergeMonitoringServerPasswords(
      sanitizeMonitoringSnapshotForStorage(makeSnapshot('old')),
      { 'owl0101/': 'vault-secret' }
    )
    expect(merged.objects[0].serverPassword).toBe('vault-secret')
  })
})

describe('hydrateMonitoringSnapshot', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('imports legacy server passwords into the vault and removes all secrets from localStorage', async () => {
    const storage = makeStorage({ [STORAGE_KEY]: JSON.stringify(makeSnapshot('legacy-secret')) })
    vi.stubGlobal('localStorage', storage)

    const replace = vi.fn(async (secrets: Record<string, string>): Promise<MonitoringSecretsReplaceResult> => {
      expect(secrets).toEqual({ 'owl0101/': 'legacy-secret' })
      return { ok: true }
    })
    vi.stubGlobal('window', {
      api: {
        monitoringSecretsRead: async () => ({ ok: true, secrets: {} }),
        monitoringSecretsReplace: replace
      }
    })

    const result = await hydrateMonitoringSnapshot()
    expect(result.error).toBeUndefined()
    expect(result.snapshot.objects[0].serverPassword).toBe('legacy-secret')
    expect(result.snapshot.objects[0].guardDevices).toBeUndefined()

    const persisted = storage.getItem(STORAGE_KEY) ?? ''
    expect(persisted).not.toContain('legacy-secret')
    expect(persisted).not.toContain('device-secret')
    expect(JSON.parse(persisted).objects[0].serverPassword).toBe('')
  })

  it('prefers the vault password over a stale legacy value', async () => {
    const storage = makeStorage({ [STORAGE_KEY]: JSON.stringify(makeSnapshot('legacy-secret')) })
    vi.stubGlobal('localStorage', storage)
    const replace = vi.fn(async (): Promise<MonitoringSecretsReplaceResult> => ({ ok: true }))
    vi.stubGlobal('window', {
      api: {
        monitoringSecretsRead: async () => ({ ok: true, secrets: { 'owl0101/': 'vault-secret' } }),
        monitoringSecretsReplace: replace
      }
    })

    const result = await hydrateMonitoringSnapshot()
    expect(result.error).toBeUndefined()
    expect(result.snapshot.objects[0].serverPassword).toBe('vault-secret')
    expect(replace).not.toHaveBeenCalled()
    expect(storage.getItem(STORAGE_KEY)).not.toContain('legacy-secret')
  })

  it('keeps legacy data intact when the vault cannot be opened', async () => {
    const legacy = JSON.stringify(makeSnapshot('legacy-secret'))
    const storage = makeStorage({ [STORAGE_KEY]: legacy })
    vi.stubGlobal('localStorage', storage)
    const replace = vi.fn(async (): Promise<MonitoringSecretsReplaceResult> => ({ ok: true }))
    vi.stubGlobal('window', {
      api: {
        monitoringSecretsRead: async () => ({ ok: false, error: 'Системное шифрование недоступно' }),
        monitoringSecretsReplace: replace
      }
    })

    const result = await hydrateMonitoringSnapshot()
    expect(result.error).toContain('Системное шифрование недоступно')
    expect(storage.getItem(STORAGE_KEY)).toBe(legacy)
    expect(replace).not.toHaveBeenCalled()
  })
})
