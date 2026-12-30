/**
 * One-time import of portable user data from a local NVI KnowHub profile into
 * the NVI Hub profile. The fork intentionally keeps a separate userData
 * directory, so without this step a machine that already has the original app
 * starts with no monitoring servers, WinBox configurations or fuel form.
 *
 * Only portable data is copied. Chromium caches, logs, cookies, window state
 * and machine-specific discovery helper files are left behind.
 */
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'

export const LEGACY_USER_DATA_NAME = 'nvi-knowhub'
export const PORTABLE_PROFILE_FOLDERS = ['Local Storage', 'content', 'winbox'] as const
export type PortableProfileFolder = (typeof PORTABLE_PROFILE_FOLDERS)[number]

const LOCAL_STORAGE_IMPORT_MARKER = '.legacy-profile-imported'
const DEFAULT_FUEL_FORM = {
  kmStart: '0',
  kmEnd: '0',
  startL: '0',
  refuel: '0',
  preheat: '0',
  idleH: '0',
  norm100: '10,4',
  normIdle: '1',
  normPreheat: '0,9'
} as const

export interface LegacyProfileLog {
  info(message: string): void
  warn(message: string, err?: unknown): void
}

function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * Candidate legacy profile directories in priority order: an explicit path,
 * the standard Windows AppData location, and the portable copies that ship
 * next to a source checkout or unpacked build.
 */
export function legacyProfileCandidates(
  appDataDir: string,
  explicitPath?: string | null,
  searchRoots: readonly string[] = []
): string[] {
  const candidates: string[] = []
  const trimmedExplicit = explicitPath?.trim()
  if (trimmedExplicit) candidates.push(trimmedExplicit)
  candidates.push(join(appDataDir, LEGACY_USER_DATA_NAME))
  candidates.push(join(appDataDir, 'NVI KnowHub'))
  for (const root of searchRoots) {
    candidates.push(join(root, 'UserAppDataRoaming', LEGACY_USER_DATA_NAME))
    candidates.push(join(root, 'UserAppDataRoaming', 'NVI KnowHub'))
  }
  return candidates.filter(
    (candidate, index) => candidates.findIndex((other) => samePath(other, candidate)) === index
  )
}

/** A LevelDB directory counts as populated only when it has real user rows. */
export function localStorageHasUserData(profileDir: string): boolean {
  const leveldb = join(profileDir, 'Local Storage', 'leveldb')
  if (!existsSync(leveldb)) return false
  try {
    return readdirSync(leveldb).some((name) => {
      if (name.endsWith('.ldb') || name.endsWith('.sst')) return true
      if (!name.endsWith('.log')) return false
      try {
        return statSync(join(leveldb, name)).size > 0
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

function directoryHasEntries(dir: string): boolean {
  if (!existsSync(dir)) return false
  try {
    return readdirSync(dir).length > 0
  } catch {
    return false
  }
}

function readLeveldbTexts(profileDir: string): string[] {
  const leveldb = join(profileDir, 'Local Storage', 'leveldb')
  if (!existsSync(leveldb)) return []
  const texts: string[] = []
  for (const name of readdirSync(leveldb)) {
    if (!name.endsWith('.ldb') && !name.endsWith('.sst') && !name.endsWith('.log')) continue
    try {
      const buffer = readFileSync(join(leveldb, name))
      if (buffer.length === 0) continue
      // Chromium stores Latin-1 values byte-per-character and other strings as
      // UTF-16LE inside LevelDB, so inspect both views.
      texts.push(buffer.toString('latin1'), buffer.toString('utf16le'))
    } catch {
      // A file may be locked by another running copy; skip it.
    }
  }
  return texts
}

/** JSON values that follow a localStorage key inside a LevelDB record. */
function jsonValuesAfterKey(text: string, key: string): unknown[] {
  const values: unknown[] = []
  let from = 0
  while (from < text.length) {
    const keyAt = text.indexOf(key, from)
    if (keyAt === -1) break
    from = keyAt + key.length
    const open = text.indexOf('{', from)
    if (open === -1 || open - from > 80) continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = open; i < text.length; i++) {
      const character = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === '"') inString = false
        continue
      }
      if (character === '"') inString = true
      else if (character === '{') depth += 1
      else if (character === '}') {
        depth -= 1
        if (depth === 0) {
          try {
            values.push(JSON.parse(text.slice(open, i + 1)))
          } catch {
            // Not a complete JSON value in this record.
          }
          break
        }
      }
    }
  }
  return values
}

function isMeaningfulFuelForm(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const form = value as Record<string, unknown>
  return Object.entries(DEFAULT_FUEL_FORM).some(([key, defaultValue]) => form[key] !== defaultValue)
}

/**
 * True when the new profile already contains data the user entered or changed:
 * monitoring objects, saved WinBox configurations or a non-default fuel form.
 * Chromium's default rows (`{"objects":[]}`, the zero fuel form, UI modes) do
 * not count, otherwise the original settings could never be imported after the
 * first launch of this build.
 */
export function hasMeaningfulLocalSettings(profileDir: string): boolean {
  for (const text of readLeveldbTexts(profileDir)) {
    if (text.includes('winbox-configs-v1')) return true
    for (const value of jsonValuesAfterKey(text, 'monitoring-tool-v1')) {
      const objects = (value as { objects?: unknown } | null)?.objects
      if (Array.isArray(objects) && objects.length > 0) return true
    }
    for (const value of jsonValuesAfterKey(text, 'fuel-tool-form-v2')) {
      if (isMeaningfulFuelForm(value)) return true
    }
  }
  return false
}

function shouldImportFolder(
  folder: PortableProfileFolder,
  sourceProfile: string,
  targetProfile: string
): boolean {
  const source = join(sourceProfile, folder)
  const target = join(targetProfile, folder)
  if (!existsSync(source) || samePath(source, target)) return false
  if (folder === 'Local Storage') {
    return (
      localStorageHasUserData(sourceProfile) &&
      !hasMeaningfulLocalSettings(targetProfile) &&
      !existsSync(join(targetProfile, LOCAL_STORAGE_IMPORT_MARKER))
    )
  }
  return directoryHasEntries(source) && !directoryHasEntries(target)
}

function replaceFolder(source: string, target: string): void {
  const temporary = `${target}.legacy-import`
  rmSync(temporary, { recursive: true, force: true })
  try {
    cpSync(source, temporary, { recursive: true })
    rmSync(target, { recursive: true, force: true })
    renameSync(temporary, target)
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}

/** First legacy profile that actually contains portable user data. */
export function findLegacyProfile(candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const hasData =
      localStorageHasUserData(candidate) ||
      PORTABLE_PROFILE_FOLDERS.some((folder) => {
        if (folder === 'Local Storage') return false
        return directoryHasEntries(join(candidate, folder))
      })
    if (hasData) return candidate
  }
  return null
}

/**
 * Imports only folders missing from the new profile. Existing NVI Hub data is
 * never overwritten, so the operation is safe to run on every launch.
 */
export function migrateLegacyProfileData(
  legacyProfile: string,
  targetProfile: string,
  log: LegacyProfileLog
): PortableProfileFolder[] {
  const imported: PortableProfileFolder[] = []
  if (samePath(legacyProfile, targetProfile)) return imported

  for (const folder of PORTABLE_PROFILE_FOLDERS) {
    if (!shouldImportFolder(folder, legacyProfile, targetProfile)) continue
    try {
      replaceFolder(join(legacyProfile, folder), join(targetProfile, folder))
      if (folder === 'Local Storage') {
        writeFileSync(join(targetProfile, LOCAL_STORAGE_IMPORT_MARKER), `${legacyProfile}\n`, 'utf8')
      }
      imported.push(folder)
      log.info(`Legacy profile: imported ${folder} from ${legacyProfile}`)
    } catch (error) {
      log.warn(`Legacy profile: failed to import ${folder}`, error)
    }
  }
  return imported
}
