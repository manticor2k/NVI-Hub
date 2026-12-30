/**
 * Reverse conversion for articles that exist only as published HTML.
 *
 * The server originally contained published HTML but no drafts, which made
 * such articles impossible to edit in the admin panel. This module turns the
 * HTML produced by html-renderer.ts back into BlockNote blocks and extracts
 * embedded images/videos into uploads so a draft stays small and editable.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parse, NodeType, type HTMLElement, type Node } from 'node-html-parser'
import { withBase } from './base-path.js'
import type { BNBlock, BNInlineContent } from './html-renderer.js'

const MAX_EXTRACTED_BYTES = 32 * 1024 * 1024
const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4'])

interface State {
  contentDir: string
  counter: number
  idPrefix: string
}

function classOf(el: HTMLElement): string {
  return el.getAttribute('class') ?? ''
}

function hasClass(el: HTMLElement, name: string): boolean {
  return classOf(el)
    .split(/\s+/)
    .filter(Boolean)
    .includes(name)
}

function nextId(state: State): string {
  const id = `${state.idPrefix}-b${state.counter}`
  state.counter += 1
  return id
}

function makeBlock(
  state: State,
  type: string,
  props: Record<string, unknown>,
  content: unknown,
  children: BNBlock[] = []
): BNBlock {
  return { id: nextId(state), type, props, content: content as BNBlock['content'], children }
}

function hasVisibleInline(nodes: BNInlineContent[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'text') return (node.text ?? '').trim().length > 0
    return (node.content ?? []).some((child) => (child.text ?? '').trim().length > 0)
  })
}

function isSafeHref(href: string): boolean {
  return /^(?:https?:|mailto:|tel:|#|\/(?!\/))/i.test(href)
}

function forwardText(text: string, styles: Record<string, boolean>): BNInlineContent {
  return { type: 'text', text, styles: { ...styles } }
}

function parseInline(
  nodes: Node[],
  state: State,
  styles: Record<string, boolean> = {}
): BNInlineContent[] {
  const result: BNInlineContent[] = []
  for (const node of nodes) {
    if (node.nodeType === NodeType.TEXT_NODE) {
      const text = node.text
      if (text) result.push(forwardText(text, styles))
      continue
    }
    if (node.nodeType !== NodeType.ELEMENT_NODE) continue
    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()
    const cls = classOf(el)
    if (cls.includes('article-callout__icon') || cls.includes('article-callout__label')) continue

    switch (tag) {
      case 'br':
        result.push(forwardText(' ', styles))
        break
      case 'strong':
      case 'b':
        result.push(...parseInline(el.childNodes, state, { ...styles, bold: true }))
        break
      case 'em':
      case 'i':
        result.push(...parseInline(el.childNodes, state, { ...styles, italic: true }))
        break
      case 'u':
        result.push(...parseInline(el.childNodes, state, { ...styles, underline: true }))
        break
      case 's':
      case 'strike':
      case 'del':
        result.push(...parseInline(el.childNodes, state, { ...styles, strikethrough: true }))
        break
      case 'code':
        result.push(...parseInline(el.childNodes, state, { ...styles, code: true }))
        break
      case 'a': {
        const href = el.getAttribute('href') ?? ''
        if (!isSafeHref(href)) {
          result.push(...parseInline(el.childNodes, state, styles))
          break
        }
        const inner = parseInline(el.childNodes, state, styles).filter(
          (child): child is Extract<BNInlineContent, { type: 'text' }> => child.type === 'text'
        )
        if (inner.length) result.push({ type: 'link', href, content: inner })
        break
      }
      case 'img': {
        const alt = el.getAttribute('alt') ?? ''
        if (alt) result.push(forwardText(alt, styles))
        break
      }
      case 'svg':
        break
      default:
        result.push(...parseInline(el.childNodes, state, styles))
        break
    }
  }
  return result
}

function parseCodeBlock(pre: HTMLElement, state: State): BNBlock {
  // node-html-parser keeps <pre> content raw, so pre.text may include the
  // literal <code ...> wrapper. Strip it and recover the language class.
  const raw = pre.text
  const language =
    /^\s*<code\b[^>]*\bclass="[^"]*\blanguage-([A-Za-z0-9_+-]+)/i.exec(raw)?.[1] ?? ''
  const text = raw
    .replace(/^\s*<code\b[^>]*>/i, '')
    .replace(/<\/code>\s*$/i, '')
    .replace(/\n$/, '')
  return makeBlock(state, 'codeBlock', { language }, [forwardText(text, {})])
}

function parseList(el: HTMLElement, state: State, ordered: boolean): BNBlock[] {
  const checkList = hasClass(el, 'article-task-list--checks')
  const itemType = checkList ? 'checkListItem' : ordered ? 'numberedListItem' : 'bulletListItem'
  const blocks: BNBlock[] = []
  for (const child of el.childNodes) {
    if (child.nodeType !== NodeType.ELEMENT_NODE) continue
    const li = child as HTMLElement
    if (li.tagName.toLowerCase() !== 'li') continue
    const inline: BNInlineContent[] = []
    const children: BNBlock[] = []

    for (const item of li.childNodes) {
      if (item.nodeType === NodeType.TEXT_NODE) {
        inline.push(...parseInline([item], state))
        continue
      }
      if (item.nodeType !== NodeType.ELEMENT_NODE) continue
      const sub = item as HTMLElement
      const tag = sub.tagName.toLowerCase()
      if (tag === 'ul' || tag === 'ol') {
        children.push(...parseList(sub, state, tag === 'ol'))
      } else if (tag === 'pre') {
        children.push(parseCodeBlock(sub, state))
      } else if (tag === 'table') {
        children.push(parseTable(sub, state))
      } else if (tag === 'p') {
        const paragraphInline = parseInline(sub.childNodes, state)
        if (hasVisibleInline(inline) || !hasVisibleInline(paragraphInline)) {
          if (hasVisibleInline(paragraphInline)) {
            children.push(makeBlock(state, 'paragraph', {}, paragraphInline))
          }
        } else {
          inline.push(...paragraphInline)
        }
      } else if (tag === 'div' || tag === 'section') {
        children.push(...parseBlocks(sub.childNodes, state))
      } else {
        inline.push(...parseInline([sub], state))
      }
    }

    const props = checkList ? { checked: hasClass(li, 'is-done') } : {}
    blocks.push(
      makeBlock(
        state,
        itemType,
        props,
        hasVisibleInline(inline) ? inline : [],
        children
      )
    )
  }
  return blocks
}

function parseTable(el: HTMLElement, state: State): BNBlock {
  const rows: Array<{
    cells: Array<{ textAlign: string; content: BNInlineContent[] }>
  }> = []
  for (const row of el.querySelectorAll('tr')) {
    const cells: Array<{ textAlign: string; content: BNInlineContent[] }> = []
    for (const cell of row.childNodes) {
      if (cell.nodeType !== NodeType.ELEMENT_NODE) continue
      const cellEl = cell as HTMLElement
      const tag = cellEl.tagName.toLowerCase()
      if (tag !== 'td' && tag !== 'th') continue
      const style = cellEl.getAttribute('style') ?? ''
      const align = /text-align:\s*(left|center|right)/i.exec(style)?.[1]?.toLowerCase() ?? 'left'
      cells.push({ textAlign: align, content: parseInline(cellEl.childNodes, state) })
    }
    if (cells.length) rows.push({ cells })
  }
  return makeBlock(state, 'table', {}, { type: 'tableContent', rows }, [])
}

function parseCallout(el: HTMLElement, state: State): BNBlock {
  const variant = hasClass(el, 'article-callout--warning')
    ? 'warning'
    : hasClass(el, 'article-callout--important')
      ? 'important'
      : 'info'
  const body = el.querySelector('.article-callout__body')
  const content = parseInline(body ? body.childNodes : el.childNodes, state)
  return makeBlock(state, 'callout', { variant }, content, [])
}

function materializeMedia(src: string, state: State): string {
  if (!src.startsWith('data:')) return src
  const match = /^data:(image|video)\/([A-Za-z0-9.+-]+);base64,([\s\S]+)$/i.exec(src)
  if (!match) return src
  let ext = match[2].toLowerCase()
  if (ext === 'jpeg') ext = 'jpg'
  if (!MEDIA_EXTENSIONS.has(ext)) return src
  const buffer = Buffer.from(match[3], 'base64')
  if (!buffer.length || buffer.length > MAX_EXTRACTED_BYTES) return src
  const digest = createHash('sha1').update(buffer).digest('hex').slice(0, 12)
  const filename = `legacy-${digest}.${ext}`
  const uploadsDir = join(state.contentDir, 'uploads')
  mkdirSync(uploadsDir, { recursive: true })
  const filePath = join(uploadsDir, filename)
  if (!existsSync(filePath)) writeFileSync(filePath, buffer)
  return withBase(`/content/uploads/${filename}`)
}

function parseWidth(style: string): number | undefined {
  const match = /(?:^|;)\s*width:\s*(\d+(?:\.\d+)?)px/i.exec(style)
  if (!match) return undefined
  const value = Number(match[1])
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function parseMediaBlock(el: HTMLElement, state: State, kind: 'image' | 'video'): BNBlock | null {
  const img = kind === 'image' ? el.querySelector('img') : null
  const video = kind === 'video' ? el.querySelector('video') : null
  const media = img ?? video
  if (!media) return null
  let src = media.getAttribute('src') ?? ''
  if (kind === 'video' && !src) {
    src = media.querySelector('source')?.getAttribute('src') ?? ''
  }
  if (!src) return null
  const url = materializeMedia(src, state)
  const caption = el.querySelector('figcaption')?.text.trim() ?? ''
  const props: Record<string, unknown> = { url, caption }
  if (kind === 'image') {
    const width = parseWidth(media.getAttribute('style') ?? '')
    const attrWidth = Number(media.getAttribute('width'))
    if (width) props.width = width
    else if (Number.isFinite(attrWidth) && attrWidth > 0) props.width = attrWidth
  }
  return makeBlock(state, kind, props, [], [])
}

function parseBlocks(nodes: Node[], state: State): BNBlock[] {
  const blocks: BNBlock[] = []
  for (const node of nodes) {
    if (node.nodeType === NodeType.TEXT_NODE) {
      const text = node.text.trim()
      if (text) blocks.push(makeBlock(state, 'paragraph', {}, [forwardText(text, {})]))
      continue
    }
    if (node.nodeType !== NodeType.ELEMENT_NODE) continue
    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()

    if (tag === 'h1') continue
    if (tag === 'p' && hasClass(el, 'lead')) continue

    if (tag === 'section' || (tag === 'div' && hasClass(el, 'article-section-card'))) {
      blocks.push(...parseBlocks(el.childNodes, state))
      continue
    }

    if (/^h[2-6]$/.test(tag)) {
      const content = parseInline(el.childNodes, state)
      if (hasVisibleInline(content)) {
        const level = Math.min(3, Math.max(2, Number(tag[1])))
        blocks.push(makeBlock(state, 'heading', { level }, content))
      }
      continue
    }

    if (tag === 'p') {
      const content = parseInline(el.childNodes, state)
      if (hasVisibleInline(content)) blocks.push(makeBlock(state, 'paragraph', {}, content))
      continue
    }

    if (tag === 'ul' || tag === 'ol') {
      blocks.push(...parseList(el, state, tag === 'ol'))
      continue
    }

    if (tag === 'pre') {
      blocks.push(parseCodeBlock(el, state))
      continue
    }

    if (tag === 'blockquote') {
      blocks.push(parseCallout(el, state))
      continue
    }

    if (tag === 'table') {
      blocks.push(parseTable(el, state))
      continue
    }

    if (hasClass(el, 'article-table-wrap')) {
      const table = el.querySelector('table')
      if (table) blocks.push(parseTable(table, state))
      continue
    }

    if (hasClass(el, 'article-image-wrap')) {
      const block = parseMediaBlock(el, state, 'image')
      if (block) blocks.push(block)
      continue
    }

    if (hasClass(el, 'article-video-wrap')) {
      const block = parseMediaBlock(el, state, 'video')
      if (block) blocks.push(block)
      continue
    }

    if (tag === 'hr') continue

    if (tag === 'div' || tag === 'figure' || tag === 'article' || tag === 'section') {
      blocks.push(...parseBlocks(el.childNodes, state))
      continue
    }

    const content = parseInline([el], state)
    if (hasVisibleInline(content)) blocks.push(makeBlock(state, 'paragraph', {}, content))
  }
  return blocks
}

export interface PublishedHtmlArticle {
  title: string
  lead: string
  blocks: BNBlock[]
}

export function htmlToArticleBlocks(
  html: string,
  options: { contentDir: string; idPrefix: string }
): PublishedHtmlArticle {
  const root = parse(html, { comment: false } as never)
  const title = root.querySelector('h1')?.text.trim() ?? ''
  const leadEl = root.querySelector('p.lead')
  const lead = leadEl?.text.trim() ?? ''
  const state: State = {
    contentDir: options.contentDir,
    counter: 0,
    idPrefix: options.idPrefix
  }
  return { title, lead, blocks: parseBlocks(root.childNodes, state) }
}
