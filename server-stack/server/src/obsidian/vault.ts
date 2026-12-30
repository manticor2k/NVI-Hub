/**
 * Reads an Obsidian vault folder into a transport payload:
 * Markdown notes plus referenced binary assets (images and attachments).
 *
 * Only files actually referenced from notes are included. The payload is sent
 * to the import module (or produced inside the server when the vault folder is
 * mounted), so importing does not depend on the client having file access.
 */
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'fs'
import { basename, extname, join, relative, sep } from 'path'

const IGNORED_DIRECTORIES = new Set(['.obsidian', '.trash', '.git', 'node_modules'])
const MAX_ASSET_BYTES = 12 * 1024 * 1024

export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
export const ATTACHMENT_EXTENSIONS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'txt', 'csv', 'zip', 'ovpn', 'pem'
])
export const ASSET_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...ATTACHMENT_EXTENSIONS])

export const ASSET_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  zip: 'application/zip',
  ovpn: 'application/x-openvpn-profile',
  pem: 'application/x-pem-file'
}

export interface ObsidianVaultFile {
  /** POSIX-style path relative to the vault root. */
  path: string
  content: string
  modifiedAt: string
}

export interface ObsidianVaultAsset {
  path: string
  dataUrl: string
}

export interface ObsidianVaultPayload {
  files: ObsidianVaultFile[]
  assets: ObsidianVaultAsset[]
}

function normalizeRelative(root: string, full: string): string {
  return relative(root, full).split(sep).join('/')
}

function walk(root: string, dir: string, result: string[]): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name)) continue
      walk(root, full, result)
    } else if (entry.isFile()) {
      result.push(normalizeRelative(root, full))
    }
  }
}

function extension(path: string): string {
  return extname(path).slice(1).toLowerCase()
}

function findAsset(
  allFiles: string[],
  fromFile: string,
  target: string
): string | null {
  const cleaned = target.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!cleaned || /^(?:[a-z][a-z0-9+.-]*:)/i.test(cleaned)) return null
  const ext = extension(cleaned)
  if (!ASSET_EXTENSIONS.has(ext)) return null

  const exact = cleaned.replace(/^\/+/, '')
  const exactLower = exact.toLowerCase()
  const exactMatch = allFiles.find((file) => file.toLowerCase() === exactLower)
  if (exactMatch) return exactMatch

  // Obsidian resolves embeds relative to the note first, then by basename
  // anywhere in the vault.
  const noteDir = fromFile.includes('/') ? fromFile.slice(0, fromFile.lastIndexOf('/')) : ''
  if (noteDir) {
    const relativeCandidate = `${noteDir}/${exact}`.toLowerCase()
    const relativeMatch = allFiles.find((file) => file.toLowerCase() === relativeCandidate)
    if (relativeMatch) return relativeMatch
  }

  const wantedBase = basename(cleaned).toLowerCase()
  return allFiles.find((file) => basename(file).toLowerCase() === wantedBase) ?? null
}

function collectReferences(markdown: string, fromFile: string, allFiles: string[]): string[] {
  const found = new Set<string>()

  const wiki = /(!?)\[\[([^\]\n]+)\]\]/g
  let match: RegExpExecArray | null
  while ((match = wiki.exec(markdown))) {
    const raw = match[2].replace(/\\\|/g, '|')
    const pipe = raw.indexOf('|')
    const targetPart = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim()
    const hashIndex = targetPart.indexOf('#')
    const target = (hashIndex >= 0 ? targetPart.slice(0, hashIndex) : targetPart).trim()
    if (!target) continue
    const resolved = findAsset(allFiles, fromFile, target)
    if (resolved) found.add(resolved)
  }

  const markdownLinks = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  while ((match = markdownLinks.exec(markdown))) {
    const raw = match[1].trim().replace(/^<|>$/g, '')
    if (!raw || raw.startsWith('#') || /^(?:https?:|data:|mailto:|tel:)/i.test(raw)) continue
    let decoded = raw
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      // keep raw
    }
    const resolved = findAsset(allFiles, fromFile, decoded)
    if (resolved) found.add(resolved)
  }

  return [...found]
}

export function readObsidianVault(vaultDir: string): ObsidianVaultPayload {
  if (!vaultDir || !existsSync(vaultDir)) {
    throw new Error(`Папка Obsidian не найдена: ${vaultDir || '(не задана)'}`)
  }

  const allFiles: string[] = []
  walk(vaultDir, vaultDir, allFiles)
  allFiles.sort((a, b) => a.localeCompare(b, 'ru'))

  const markdownFiles = allFiles.filter((file) => file.toLowerCase().endsWith('.md'))
  const files: ObsidianVaultFile[] = []
  const referenced = new Set<string>()

  for (const relativePath of markdownFiles) {
    const full = join(vaultDir, ...relativePath.split('/'))
    const content = readFileSync(full, 'utf8')
    const modifiedAt = statSync(full).mtime.toISOString()
    files.push({ path: relativePath, content, modifiedAt })
    for (const asset of collectReferences(content, relativePath, allFiles)) {
      referenced.add(asset)
    }
  }

  const assets: ObsidianVaultAsset[] = []
  for (const relativePath of [...referenced].sort((a, b) => a.localeCompare(b, 'ru'))) {
    const full = join(vaultDir, ...relativePath.split('/'))
    try {
      const size = statSync(full).size
      if (size > MAX_ASSET_BYTES) {
        console.warn(`[obsidian] skip large asset ${relativePath} (${size} bytes)`)
        continue
      }
      const data = readFileSync(full)
      const mime = ASSET_MIME[extension(relativePath)] ?? 'application/octet-stream'
      assets.push({
        path: relativePath,
        dataUrl: `data:${mime};base64,${data.toString('base64')}`
      })
    } catch (error) {
      console.warn(`[obsidian] failed to read asset ${relativePath}`, error)
    }
  }

  return { files, assets }
}
