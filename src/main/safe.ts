/**
 * URL allowlisting and safe resolution of content HTML paths
 * (path-traversal guards for userData/content).
 */
import { isAbsolute, relative, resolve, sep } from 'path'

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

/** Attachment MIME types that may be embedded in article HTML and saved locally. */
const ALLOWED_ATTACHMENT_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/octet-stream',
  'application/x-openvpn-profile',
  'application/x-pem-file',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])

const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024

/**
 * Decode an attachment embedded in published article HTML. Only base64 data
 * URLs with document/image MIME types are accepted; executable/web formats are
 * rejected even if a malicious server were to send them.
 */
export function decodeAttachmentDataUrl(
  dataUrl: string
): { mime: string; buffer: Buffer } | null {
  if (typeof dataUrl !== 'string') return null
  const match = /^data:([a-z0-9.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl)
  if (!match) return null
  const mime = match[1].toLowerCase()
  if (!ALLOWED_ATTACHMENT_MIME.has(mime)) return null
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
  if (!buffer.length || buffer.length > MAX_ATTACHMENT_BYTES) return null
  return { mime, buffer }
}

/** Make a link caption safe to use as a suggested save-dialog file name. */
export function sanitizeAttachmentFileName(value: string): string {
  const withoutControlChars = [...value]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code >= 0x20 && code !== 0x7f
    })
    .join('')
  const cleaned = withoutControlChars
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  const base = cleaned || 'attachment'
  return base.length > 120 ? base.slice(0, 120) : base
}

/** Allow only safe schemes for shell.openExternal / window.open. */
export function isAllowedExternalUrl(url: string): boolean {
  if (typeof url !== 'string' || !url.trim()) return false
  try {
    const parsed = new URL(url)
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)
  } catch {
    return false
  }
}

/**
 * Resolve a content-relative path and ensure it stays inside `contentRoot`.
 * Rejects absolute paths, null bytes, `..` escapes, and non-.html names.
 */
export function resolveContentHtmlPath(contentRoot: string, htmlFile: string): string | null {
  if (typeof htmlFile !== 'string' || !htmlFile.trim()) return null
  if (htmlFile.includes('\0')) return null
  if (isAbsolute(htmlFile)) return null

  const normalized = htmlFile.replace(/\\/g, '/')
  if (normalized.split('/').some((part) => part === '..')) return null
  if (!/\.html$/i.test(normalized)) return null
  if (!/^[a-zA-Z0-9._/-]+\.html$/i.test(normalized)) return null

  const root = resolve(contentRoot)
  const full = resolve(root, normalized)
  const rel = relative(root, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  if (!(full === root || full.startsWith(root + sep))) return null

  return full
}

/** True if navigation stays on the packaged renderer or the Vite dev URL. */
export function isAllowedAppNavigation(url: string, rendererDevUrl: string | undefined): boolean {
  if (typeof url !== 'string' || !url) return false

  try {
    if (rendererDevUrl) {
      const allowed = new URL(rendererDevUrl)
      const target = new URL(url)
      if (target.origin === allowed.origin) return true
    }
  } catch {
    // ignore invalid renderer URL
  }

  try {
    const target = new URL(url)
    return target.protocol === 'file:'
  } catch {
    return false
  }
}
