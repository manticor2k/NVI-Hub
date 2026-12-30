/**
 * Shared media handling for published article HTML.
 *
 * - Editor uploads/media blocks are stored as /content/uploads/... URLs.
 * - Published HTML embeds images and videos as data: URLs (the desktop client
 *   downloads only HTML files, so everything visual must travel inside HTML).
 * - Attachments (docx, xlsx, ovpn, pem, ...) are also embedded as data: URLs;
 *   the client saves them locally on click. This keeps imported knowledge-base
 *   articles fully usable even when the server is unavailable.
 */
import { existsSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { basePath } from './base-path.js'
import { blocksToArticleHtml, type BNBlock } from './html-renderer.js'

/** Per-file and per-article limits for embedded attachments (raw bytes). */
const MAX_EMBEDDED_FILE_BYTES = 12 * 1024 * 1024
const MAX_EMBEDDED_TOTAL_BYTES = 10 * 1024 * 1024

const ATTACHMENT_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  txt: 'text/plain',
  csv: 'text/csv',
  ovpn: 'application/x-openvpn-profile',
  pem: 'application/x-pem-file'
}

function fileExtension(contentPath: string): string {
  const dot = contentPath.lastIndexOf('.')
  return dot >= 0 ? contentPath.slice(dot + 1).toLowerCase() : ''
}

export function uploadedContentPathFromUrl(value: string): string | null {
  if (!value) return null
  try {
    const pathname = value.startsWith('data:')
      ? ''
      : value.startsWith('http://') || value.startsWith('https://')
        ? new URL(value).pathname
        : value
    const prefix = `${basePath()}/content/`.replace(/^\/content\//, '/content/')
    if (!pathname.startsWith(prefix)) return null
    const contentPath = pathname.slice(prefix.length)
    return /^uploads\/[A-Za-z0-9._-]+$/.test(contentPath) ? contentPath : null
  } catch {
    return null
  }
}

export function mimeFromContentPath(contentPath: string): string {
  const ext = fileExtension(contentPath)
  if (ext === 'jpg') return 'image/jpeg'
  if (ext === 'mp4') return 'video/mp4'
  if (ATTACHMENT_MIME[ext]) return ATTACHMENT_MIME[ext]
  return ext ? `image/${ext}` : 'application/octet-stream'
}

export function inlineUploadedMedia(blocks: BNBlock[], contentDir: string): BNBlock[] {
  const inlineBlock = (block: BNBlock): BNBlock => {
    let next = block
    const url = typeof block.props?.url === 'string' ? block.props.url : ''
    const contentPath = uploadedContentPathFromUrl(url)
    if ((block.type === 'image' || block.type === 'video') && contentPath) {
      const filePath = join(contentDir, contentPath)
      if (existsSync(filePath)) {
        const mime = mimeFromContentPath(contentPath)
        const dataUrl = `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
        next = { ...block, props: { ...block.props, url: dataUrl } }
      }
    }

    if (Array.isArray(next.children) && next.children.length > 0) {
      const children = next.children.map(inlineBlock)
      if (children.some((child, index) => child !== next.children[index])) {
        next = { ...next, children }
      }
    }

    return next
  }

  return blocks.map(inlineBlock)
}

/**
 * Replace links to non-media uploads with data: URLs. Images/videos are
 * already inlined by inlineUploadedMedia; everything else (documents, keys,
 * archives) is embedded here so it stays downloadable offline from the client.
 */
export function inlineUploadedAttachments(html: string, contentDir: string): string {
  let embeddedBytes = 0
  return html.replace(/\b(href|src)="([^"]+)"/g, (match, attr: string, value: string) => {
    if (value.startsWith('data:')) return match
    const contentPath = uploadedContentPathFromUrl(value)
    if (!contentPath) return match
    const ext = fileExtension(contentPath)
    const filePath = join(contentDir, contentPath)
    if (!existsSync(filePath)) return match
    let size: number
    try {
      size = statSync(filePath).size
    } catch {
      return match
    }
    if (
      size > MAX_EMBEDDED_FILE_BYTES ||
      embeddedBytes + size > MAX_EMBEDDED_TOTAL_BYTES
    ) {
      return match
    }
    embeddedBytes += size
    const mime = ATTACHMENT_MIME[ext] ?? 'application/octet-stream'
    const dataUrl = `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
    return `${attr}="${dataUrl}"`
  })
}

export function renderPublishedArticleHtml(
  title: string,
  lead: string,
  blocks: BNBlock[],
  contentDir: string
): string {
  const html = blocksToArticleHtml(title, lead, inlineUploadedMedia(blocks, contentDir))
  return inlineUploadedAttachments(html, contentDir)
}
