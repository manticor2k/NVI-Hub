import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findLegacyProfile,
  hasMeaningfulLocalSettings,
  legacyProfileCandidates,
  localStorageHasUserData,
  migrateLegacyProfileData
} from './legacyProfile'

const temporaryDirectories: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nvi-hub-legacy-'))
  temporaryDirectories.push(dir)
  return dir
}

function writeLeveldb(profile: string, files: Record<string, string>): void {
  const leveldb = join(profile, 'Local Storage', 'leveldb')
  mkdirSync(leveldb, { recursive: true })
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(leveldb, name), contents)
  }
}

const log = { info: () => {}, warn: () => {} }

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('legacyProfileCandidates', () => {
  it('puts the explicit path first and avoids duplicates', () => {
    const candidates = legacyProfileCandidates('C:\\AppData', 'D:\\Legacy', ['C:\\Repo', 'C:\\Repo'])
    expect(candidates[0]).toBe('D:\\Legacy')
    expect(candidates).toContain(join('C:\\AppData', 'nvi-knowhub'))
    expect(candidates).toContain(join('C:\\Repo', 'UserAppDataRoaming', 'nvi-knowhub'))
    expect(new Set(candidates.map((value) => value.toLowerCase())).size).toBe(candidates.length)
  })
})

describe('localStorageHasUserData', () => {
  it('ignores an empty Chromium scaffold', () => {
    const profile = tempDir()
    writeLeveldb(profile, { CURRENT: 'MANIFEST-000001', '000003.log': '' })
    expect(localStorageHasUserData(profile)).toBe(false)
  })

  it('detects LevelDB tables and non-empty logs', () => {
    const withTable = tempDir()
    writeLeveldb(withTable, { '000005.ldb': 'data' })
    expect(localStorageHasUserData(withTable)).toBe(true)

    const withLog = tempDir()
    writeLeveldb(withLog, { '000003.log': '{"monitoring-tool-v1":1}' })
    expect(localStorageHasUserData(withLog)).toBe(true)
  })
})

describe('migrateLegacyProfileData', () => {
  it('imports Local Storage over an empty target scaffold without overwriting other folders', () => {
    const legacy = tempDir()
    const target = tempDir()
    writeLeveldb(legacy, { '000005.ldb': 'legacy-settings' })
    writeLeveldb(target, { '000003.log': '', CURRENT: 'MANIFEST-000001' })
    mkdirSync(join(legacy, 'content'), { recursive: true })
    writeFileSync(join(legacy, 'content', 'article.html'), 'legacy article')
    mkdirSync(join(target, 'content'), { recursive: true })
    writeFileSync(join(target, 'content', 'article.html'), 'current article')

    const imported = migrateLegacyProfileData(legacy, target, log)

    expect(imported).toEqual(['Local Storage'])
    expect(readFileSync(join(target, 'Local Storage', 'leveldb', '000005.ldb'), 'utf8')).toBe(
      'legacy-settings'
    )
    expect(readFileSync(join(target, 'content', 'article.html'), 'utf8')).toBe('current article')
  })

  it('never overwrites settings that already exist in the NVI Hub profile', () => {
    const legacy = tempDir()
    const target = tempDir()
    writeLeveldb(legacy, { '000005.ldb': 'legacy-settings' })
    writeLeveldb(target, {
      '000007.ldb': 'winbox-configs-v1\0{"configs":[{"id":"new"}]}'
    })

    expect(migrateLegacyProfileData(legacy, target, log)).toEqual([])
    expect(readFileSync(join(target, 'Local Storage', 'leveldb', '000007.ldb'), 'utf8')).toContain(
      '"id":"new"'
    )
  })

  it('prefers the first legacy profile that contains portable data', () => {
    const empty = tempDir()
    const populated = tempDir()
    writeLeveldb(empty, { '000003.log': '' })
    writeLeveldb(populated, { '000005.ldb': 'settings' })

    expect(findLegacyProfile([join(empty, 'missing'), empty, populated])).toBe(populated)
  })

  it('imports over default rows but not after a successful import', () => {
    const legacy = tempDir()
    const target = tempDir()
    writeLeveldb(legacy, { '000005.ldb': 'legacy-settings' })
    writeLeveldb(target, {
      '000003.log':
        'monitoring-tool-v1\0{"objects":[]}' +
        'fuel-tool-form-v2\0{"kmStart":"0","kmEnd":"0","startL":"0","refuel":"0","preheat":"0","idleH":"0","norm100":"10,4","normIdle":"1","normPreheat":"0,9"}'
    })

    expect(hasMeaningfulLocalSettings(target)).toBe(false)
    expect(migrateLegacyProfileData(legacy, target, log)).toEqual(['Local Storage'])
    expect(migrateLegacyProfileData(legacy, target, log)).toEqual([])
  })
})

describe('hasMeaningfulLocalSettings', () => {
  it('detects monitoring objects and a changed fuel form', () => {
    const monitoring = tempDir()
    writeLeveldb(monitoring, {
      '000005.ldb': 'monitoring-tool-v1\0{"objects":[{"id":"server-1"}]}'
    })
    expect(hasMeaningfulLocalSettings(monitoring)).toBe(true)

    const fuel = tempDir()
    writeLeveldb(fuel, {
      '000005.ldb': 'fuel-tool-form-v2\0{"kmStart":"65192","kmEnd":"65435"}'
    })
    expect(hasMeaningfulLocalSettings(fuel)).toBe(true)
  })
})
