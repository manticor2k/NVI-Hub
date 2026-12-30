/**
 * Obsidian Markdown → BlockNote blocks.
 *
 * The converter is intentionally server-side and dependency-light: markdown-it
 * parses CommonMark/GFM (headings, lists, tables, code, quotes, inline styles),
 * and this module maps the token stream to the block schema used by NVI Hub
 * (see html-renderer.ts) and its admin editor (BlockNote 0.17).
 *
 * Obsidian-specific constructs handled here:
 *   - ![[image.png|240]]   → image block (standalone) or link (inside text/table)
 *   - ![[file.docx]]       → attachment link
 *   - [[Note]], [[Note#Heading]], [[Note#^block]], [[#^block]] → internal links
 *   - ^block-id markers    → resolved to the nearest preceding heading anchor
 *   - > 💡/⚠️ callouts     → callout blocks (info / important / warning)
 *   - bare RouterOS/shell  → fenced code blocks
 *   - #### headings        → H2/H3 (consistent article hierarchy)
 */
import MarkdownIt from 'markdown-it'
import { createHash } from 'crypto'
import { basename } from 'path'
import { slugify } from '../html-renderer.js'

export interface TextStyles {
  [key: string]: boolean
}

export interface ObsidianTextNode {
  type: 'text'
  text: string
  styles: TextStyles
}

export interface ObsidianLinkNode {
  type: 'link'
  href: string
  content: ObsidianTextNode[]
}

export interface ObsidianImageNode {
  type: 'image'
  url: string
  alt: string
  caption: string
  width?: number
}

export type ObsidianInlineNode = ObsidianTextNode | ObsidianLinkNode | ObsidianImageNode

export interface ArticleBlock {
  id: string
  type: string
  props: Record<string, unknown>
  content: unknown
  children: ArticleBlock[]
}

export interface ObsidianLinkTarget {
  articleId: string
  title: string
  /** lower-cased heading text → unique heading anchor id */
  anchorByHeading: Map<string, string>
  /** ^block-id → nearest preceding heading (slug may be empty when none) */
  blockAnchors: Map<string, { slug: string; heading: string }>
}

export interface ObsidianAssetTarget {
  url: string
  image: boolean
}

export interface ObsidianConversionContext {
  current: ObsidianLinkTarget
  findNote(name: string): ObsidianLinkTarget | null
  findAsset(name: string): ObsidianAssetTarget | null
}

export interface PreparedMarkdown {
  text: string
  anchors: Array<{ id: string; line: number }>
  headings: Array<{ text: string; slug: string; level: number; line: number }>
  minHeadingLevel: number
  tokens: MdToken[]
}

interface MdToken {
  type: string
  tag: string
  attrs?: [string, string][] | null
  map?: [number, number] | null
  nesting: number
  level: number
  children?: MdToken[] | null
  content: string
  markup: string
  info: string
  meta: unknown | null
  block: boolean
  hidden: boolean
}

const md = new MarkdownIt({ html: false, linkify: false, breaks: false, typographer: false })

export function hashMarkdownSource(raw: string): string {
  return createHash('sha256')
    .update(raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'))
    .digest('hex')
}

/** Hash of the editable article payload; used to detect edits made in admin. */
export function hashArticleContent(title: string, blocks: unknown): string {
  return createHash('sha256').update(JSON.stringify({ title, blocks })).digest('hex')
}

function tokenAttr(token: MdToken, name: string): string | null {
  const attr = token.attrs?.find(([key]) => key === name)
  return attr ? attr[1] : null
}

function plainInlineText(token: MdToken | undefined): string {
  if (!token?.children) return ''
  let out = ''
  for (const child of token.children) {
    if (child.type === 'text' || child.type === 'code_inline') out += child.content
    else if (child.type === 'softbreak' || child.type === 'hardbreak') out += ' '
    else if (child.type === 'image') out += plainInlineText(child)
  }
  return out
}

function headingKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Block anchors (^id) are not rendered as separate blocks by BlockNote, so a
 * link to them points at the nearest preceding heading. This keeps Obsidian
 * cross-links useful without inventing machine-specific anchors in the HTML.
 */
function collectBlockAnchors(
  anchors: Array<{ id: string; line: number }>,
  headings: Array<{ text: string; slug: string; level: number; line: number }>
): Map<string, { slug: string; heading: string }> {
  const result = new Map<string, { slug: string; heading: string }>()
  for (const anchor of anchors) {
    const heading = [...headings].reverse().find((item) => item.line <= anchor.line)
    result.set(anchor.id, { slug: heading?.slug ?? '', heading: heading?.text ?? '' })
  }
  return result
}

/* --------------------------------------------------------------------------
 * Source preprocessing
 * ------------------------------------------------------------------------ */

const SHELL_COMMAND = /^(?:docker|sudo|ssh|scp|wget|curl|nc|cd|ls|tar|cp|chmod|chown|systemctl|git|apt|apt-get|python3?|pip3?|npm|node|ping|telnet)\s+/
const LANGUAGE_LABELS = new Set(['routeros', 'bash', 'sh', 'shell', 'yaml', 'yml', 'json'])

function isRouterOsStart(line: string): boolean {
  return /^\/[A-Za-z][\w-]*(?:\s|$)/.test(line)
}

function isFenceLine(line: string): boolean {
  return /^\s*(`{3,}|~{3,})/.test(line)
}

function dropLanguageLabel(lines: string[]): void {
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    if (LANGUAGE_LABELS.has(trimmed.toLowerCase())) lines[i] = ''
    return
  }
}

function routerOsEnd(lines: string[], start: number): number | null {
  if (!lines[start].trimEnd().endsWith('{')) return start
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '}') return i
  }
  return null
}

function wrapBareCommands(sourceLines: string[]): string[] {
  const result: string[] = []
  let inFence = false
  for (let i = 0; i < sourceLines.length; i++) {
    const line = sourceLines[i]
    if (isFenceLine(line)) {
      inFence = !inFence
      result.push(line)
      continue
    }
    if (inFence) {
      result.push(line)
      continue
    }

    if (isRouterOsStart(line)) {
      const end = routerOsEnd(sourceLines, i)
      if (end !== null) {
        dropLanguageLabel(result)
        const block = sourceLines.slice(i, end + 1).map((item) => item.replace(/\s+$/, ''))
        result.push('```routeros', ...block, '```')
        i = end
        continue
      }
    }

    if (SHELL_COMMAND.test(line)) {
      let end = i
      while (end + 1 < sourceLines.length && SHELL_COMMAND.test(sourceLines[end + 1])) end++
      dropLanguageLabel(result)
      const block = sourceLines.slice(i, end + 1).map((item) => item.replace(/\s+$/, ''))
      result.push('```bash', ...block, '```')
      i = end
      continue
    }

    result.push(line)
  }
  return result
}

function stripFrontmatter(lines: string[]): void {
  if (lines[0]?.trim() !== '---') return
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i
      break
    }
  }
  if (end < 0) return
  for (let i = 0; i <= end; i++) lines[i] = ''
}

function preprocess(raw: string): { text: string; anchors: Array<{ id: string; line: number }> } {
  let source = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  stripFrontmatter(lines)
  source = wrapBareCommands(lines).join('\n')

  const result = source.split('\n')
  const anchors: Array<{ id: string; line: number }> = []
  let inFence = false
  for (let i = 0; i < result.length; i++) {
    const line = result[i]
    if (isFenceLine(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    if (/^\s{0,3}\^[A-Za-z0-9-]{2,}\s*$/.test(line)) {
      anchors.push({ id: line.trim().slice(1), line: i })
      result[i] = ''
      continue
    }
    const trailing = /^(.*\S)\s+\^([A-Za-z0-9-]{2,})\s*$/.exec(line)
    if (trailing) {
      anchors.push({ id: trailing[2], line: i })
      result[i] = trailing[1]
    }
  }
  return { text: result.join('\n'), anchors }
}

/* --------------------------------------------------------------------------
 * Prepared markdown: tokens, heading anchors
 * ------------------------------------------------------------------------ */

function collectHeadings(tokens: MdToken[]): PreparedMarkdown['headings'] {
  const headings: PreparedMarkdown['headings'] = []
  let quoteDepth = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type === 'blockquote_open') {
      quoteDepth += 1
      continue
    }
    if (token.type === 'blockquote_close') {
      quoteDepth = Math.max(0, quoteDepth - 1)
      continue
    }
    if (token.type !== 'heading_open' || quoteDepth > 0) continue
    const text = plainInlineText(tokens[i + 1])
    headings.push({
      text,
      slug: '',
      level: Number(token.tag.replace('h', '')) || 2,
      line: token.map?.[0] ?? 0
    })
  }

  const used = new Set<string>()
  headings.forEach((heading, index) => {
    const base = slugify(heading.text) || `section-${index + 1}`
    if (!used.has(base)) {
      heading.slug = base
      used.add(base)
      return
    }
    let suffix = 2
    while (used.has(`${base}-${suffix}`)) suffix += 1
    heading.slug = `${base}-${suffix}`
    used.add(heading.slug)
  })
  return headings
}

export function prepareMarkdown(raw: string): PreparedMarkdown {
  const { text, anchors } = preprocess(raw)
  const tokens = md.parse(text, {}) as unknown as MdToken[]
  const headings = collectHeadings(tokens)
  const minHeadingLevel = headings.length
    ? Math.min(...headings.map((heading) => heading.level))
    : 2
  return { text, anchors, headings, minHeadingLevel, tokens }
}

/* --------------------------------------------------------------------------
 * Inline conversion
 * ------------------------------------------------------------------------ */

function linkNode(text: string, href: string, styles: TextStyles): ObsidianLinkNode {
  return {
    type: 'link',
    href,
    content: [{ type: 'text', text, styles: { ...styles } }]
  }
}

function isSafeHref(href: string): boolean {
  return /^(?:https?:|mailto:|tel:|#|\/(?!\/))/i.test(href)
}

function parseImageAlias(alias: string): { width?: number; caption: string } {
  if (!alias) return { caption: '' }
  const widthMatch = /^(\d{2,5})(?:x\d{2,5})?$/.exec(alias)
  if (widthMatch) return { width: Number(widthMatch[1]), caption: '' }
  return { caption: alias }
}

function resolveWikiLink(
  isEmbed: boolean,
  inner: string,
  state: ConversionState,
  styles: TextStyles
): ObsidianInlineNode | null {
  const raw = inner.replace(/\\\|/g, '|')
  const pipe = raw.indexOf('|')
  const targetPart = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim()
  const alias = pipe >= 0 ? raw.slice(pipe + 1).trim() : ''
  const hashIndex = targetPart.indexOf('#')
  const noteName = (hashIndex >= 0 ? targetPart.slice(0, hashIndex) : targetPart).trim()
  const fragment = hashIndex >= 0 ? targetPart.slice(hashIndex + 1).trim() : ''

  // Assets are matched before notes: "photo.png" is a file, not an article.
  const asset = state.ctx.findAsset(noteName)
  if (asset) {
    if (isEmbed && asset.image) {
      const parsed = parseImageAlias(alias)
      return {
        type: 'image',
        url: asset.url,
        alt: basename(noteName),
        caption: parsed.caption,
        ...(parsed.width ? { width: parsed.width } : {})
      }
    }
    return linkNode(alias || noteName, asset.url, styles)
  }

  const target = noteName ? state.ctx.findNote(noteName) : state.ctx.current
  if (!target) return { type: 'text', text: alias || noteName || targetPart, styles: { ...styles } }

  let anchor: string | undefined
  let headingText: string | undefined
  if (fragment.startsWith('^')) {
    const block = target.blockAnchors.get(fragment.slice(1))
    if (block) {
      anchor = block.slug || undefined
      headingText = block.heading || undefined
    }
  } else if (fragment) {
    const slug = target.anchorByHeading.get(headingKey(fragment))
    if (slug) {
      anchor = slug
      headingText = fragment
    }
  }

  const href = `#article-${target.articleId}${anchor ? `/${encodeURIComponent(anchor)}` : ''}`
  let text = alias
  if (!text) {
    if (target === state.ctx.current) text = headingText || target.title
    else text = headingText ? `${target.title}: ${headingText}` : target.title
  }
  return linkNode(text, href, styles)
}

function convertInline(
  tokens: MdToken[] | null | undefined,
  state: ConversionState,
  imagesAsLinks: boolean
): ObsidianInlineNode[] {
  if (!tokens?.length) return []
  const nodes: ObsidianInlineNode[] = []
  const styles: TextStyles = {}
  const linkStack: string[] = []

  const pushPlain = (text: string, extra?: TextStyles): void => {
    if (!text) return
    const merged = { ...styles, ...(extra ?? {}) }
    const href = linkStack[linkStack.length - 1]
    if (href) {
      nodes.push(linkNode(text, href, merged))
    } else {
      nodes.push({ type: 'text', text, styles: merged })
    }
  }

  const pushText = (text: string, extra?: TextStyles): void => {
    let cursor = 0
    const re = /(!?)\[\[([^\]\n]+)\]\]/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      if (match.index > cursor) pushPlain(text.slice(cursor, match.index), extra)
      const node = resolveWikiLink(match[1] === '!', match[2], state, { ...styles, ...(extra ?? {}) })
      if (node) {
        if (imagesAsLinks && node.type === 'image') {
          nodes.push(
            linkNode(node.caption || node.alt || 'изображение', node.url, { ...styles, ...(extra ?? {}) })
          )
        } else {
          nodes.push(node)
        }
      }
      cursor = match.index + match[0].length
    }
    if (cursor < text.length) pushPlain(text.slice(cursor), extra)
  }

  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        pushText(token.content)
        break
      case 'code_inline':
        // Code spans are literal: never parse [[links]] inside them.
        pushPlain(token.content, { code: true })
        break
      case 'strong_open':
        styles.bold = true
        break
      case 'strong_close':
        delete styles.bold
        break
      case 'em_open':
        styles.italic = true
        break
      case 'em_close':
        delete styles.italic
        break
      case 's_open':
        styles.strikethrough = true
        break
      case 's_close':
        delete styles.strikethrough
        break
      case 'link_open': {
        const href = tokenAttr(token, 'href') ?? ''
        linkStack.push(isSafeHref(href) ? href : '')
        break
      }
      case 'link_close':
        linkStack.pop()
        break
      case 'softbreak':
      case 'hardbreak':
        pushPlain(' ')
        break
      case 'image': {
        const src = tokenAttr(token, 'src') ?? ''
        const alt = plainInlineText(token)
        let resolved: ObsidianImageNode | null = null
        if (/^(?:https?:|data:image\/)/i.test(src)) {
          resolved = { type: 'image', url: src, alt, caption: '' }
        } else {
          const asset = state.ctx.findAsset(src)
          if (asset?.image) resolved = { type: 'image', url: asset.url, alt, caption: '' }
        }
        if (resolved) {
          if (imagesAsLinks) {
            nodes.push(linkNode(resolved.caption || resolved.alt || 'изображение', resolved.url, { ...styles }))
          } else {
            nodes.push(resolved)
          }
        } else if (alt) {
          pushPlain(alt)
        }
        break
      }
      case 'html_inline':
        pushPlain(token.content)
        break
      default:
        break
    }
  }
  return nodes
}

/* --------------------------------------------------------------------------
 * Block conversion
 * ------------------------------------------------------------------------ */

interface ConversionState {
  ctx: ObsidianConversionContext
  shift: number
  counter: number
  idPrefix: string
}

function isImageNode(node: ObsidianInlineNode): node is ObsidianImageNode {
  return node.type === 'image'
}

function cleanInline(nodes: ObsidianInlineNode[]): Array<ObsidianTextNode | ObsidianLinkNode> {
  const result: Array<ObsidianTextNode | ObsidianLinkNode> = []
  for (const node of nodes) {
    if (node.type === 'image') continue
    if (node.type === 'text') {
      if (node.text) result.push(node)
      continue
    }
    const content = node.content.filter((item) => item.text)
    if (content.length) result.push({ ...node, content })
  }
  return result
}

function hasVisibleContent(nodes: ObsidianInlineNode[]): boolean {
  return cleanInline(nodes).some((node) => {
    if (node.type === 'text') return node.text.trim().length > 0
    return node.content.some((item) => item.text.trim().length > 0)
  })
}

function inlinePlainText(nodes: ObsidianInlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.text
      if (node.type === 'link') return node.content.map((item) => item.text).join('')
      return node.alt
    })
    .join('')
}

function imagesToLinks(nodes: ObsidianInlineNode[], styles: TextStyles = {}): ObsidianInlineNode[] {
  return nodes.map((node) => {
    if (node.type !== 'image') return node
    return linkNode(node.caption || node.alt || 'файл', node.url, styles)
  })
}

function stripLeadingEmoji(nodes: ObsidianInlineNode[]): ObsidianInlineNode[] {
  const result = [...nodes]
  while (result.length) {
    const first = result[0]
    if (first.type === 'link' || first.type === 'image') break
    const trimmed = first.text.replace(
      /^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\s])+/u,
      ''
    )
    if (!trimmed) {
      result.shift()
      continue
    }
    result[0] = { ...first, text: trimmed }
    break
  }
  return result
}

function stripLeadingLabelText(nodes: ObsidianInlineNode[]): ObsidianInlineNode[] {
  const result = [...nodes]
  while (result.length) {
    const first = result[0]
    if (first.type !== 'text') break
    const trimmed = first.text.replace(/^(?:важно|внимание|внимательно|осторожно|опасно)\s*:?\s*/i, '')
    if (!trimmed) {
      result.shift()
      continue
    }
    result[0] = { ...first, text: trimmed }
    break
  }
  return result
}

function trimLeadingWhitespace(nodes: ObsidianInlineNode[]): ObsidianInlineNode[] {
  const result = [...nodes]
  while (result.length) {
    const first = result[0]
    if (first.type !== 'text') break
    const trimmed = first.text.replace(/^\s+/, '')
    if (!trimmed) {
      result.shift()
      continue
    }
    result[0] = { ...first, text: trimmed }
    break
  }
  return result
}

function findMatching(tokens: MdToken[], start: number): number {
  const open = tokens[start]?.type ?? ''
  const base = open.replace(/_open$/, '')
  const close = `${base}_close`
  let depth = 0
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].type === open) depth += 1
    else if (tokens[i].type === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return tokens.length - 1
}

function nextBlockId(state: ConversionState): string {
  const id = `${state.idPrefix}-b${state.counter}`
  state.counter += 1
  return id
}

function makeBlock(
  state: ConversionState,
  type: string,
  props: Record<string, unknown>,
  content: unknown,
  children: ArticleBlock[] = []
): ArticleBlock {
  return { id: nextBlockId(state), type, props, content, children }
}

function imageBlock(state: ConversionState, image: ObsidianImageNode): ArticleBlock {
  const props: Record<string, unknown> = { url: image.url, caption: image.caption || '' }
  if (image.width) props.width = image.width
  return makeBlock(state, 'image', props, [], [])
}

function headingBlock(
  state: ConversionState,
  originalLevel: number,
  nodes: ObsidianInlineNode[]
): ArticleBlock | null {
  const content = cleanInline(imagesToLinks(nodes))
  if (!content.some((node) => node.type === 'text' && node.text.trim().length > 0)) return null
  // Promote shallow hierarchies (H3 → H2) and cap deeper ones at H3 so an
  // article always starts at H2 below its title.
  const level = Math.min(3, Math.max(2, originalLevel - state.shift))
  return makeBlock(state, 'heading', { level }, content, [])
}

function paragraphBlocks(state: ConversionState, nodes: ObsidianInlineNode[]): ArticleBlock[] {
  const images = nodes.filter(isImageNode)
  const rest = nodes.filter((node) => !isImageNode(node))
  const blocks: ArticleBlock[] = []
  if (hasVisibleContent(rest)) {
    blocks.push(makeBlock(state, 'paragraph', {}, cleanInline(rest), []))
  }
  for (const image of images) blocks.push(imageBlock(state, image))
  return blocks
}

function codeBlock(state: ConversionState, token: MdToken): ArticleBlock {
  const language =
    token.type === 'fence'
      ? token.info.trim().split(/\s+/)[0] ?? ''
      : ''
  return makeBlock(
    state,
    'codeBlock',
    { language },
    [{ type: 'text', text: token.content.replace(/\n$/, ''), styles: {} }],
    []
  )
}

function convertList(tokens: MdToken[], start: number, state: ConversionState): {
  blocks: ArticleBlock[]
  next: number
} {
  const ordered = tokens[start].type === 'ordered_list_open'
  const itemType = ordered ? 'numberedListItem' : 'bulletListItem'
  const end = findMatching(tokens, start)
  const blocks: ArticleBlock[] = []
  let i = start + 1

  while (i < end) {
    const token = tokens[i]
    if (token.type !== 'list_item_open') {
      i += 1
      continue
    }
    const itemEnd = findMatching(tokens, i)
    let content: Array<ObsidianTextNode | ObsidianLinkNode> = []
    let contentAssigned = false
    const children: ArticleBlock[] = []
    let j = i + 1

    while (j < itemEnd) {
      const child = tokens[j]
      if (child.type === 'paragraph_open') {
        const close = findMatching(tokens, j)
        const inline = tokens[j + 1]
        const nodes =
          inline?.type === 'inline'
            ? convertInline(inline.children, state, false)
            : []
        const images = nodes.filter(isImageNode)
        const rest = nodes.filter((node) => !isImageNode(node))
        if (!contentAssigned) {
          content = cleanInline(rest)
          contentAssigned = true
        } else if (hasVisibleContent(rest)) {
          children.push(makeBlock(state, 'paragraph', {}, cleanInline(rest), []))
        }
        for (const image of images) children.push(imageBlock(state, image))
        j = close + 1
        continue
      }
      if (child.type === 'bullet_list_open' || child.type === 'ordered_list_open') {
        const nested = convertList(tokens, j, state)
        children.push(...nested.blocks)
        j = nested.next
        continue
      }
      if (child.type === 'fence' || child.type === 'code_block') {
        children.push(codeBlock(state, child))
        j += 1
        continue
      }
      if (child.type === 'blockquote_open') {
        const nested = convertBlockquote(tokens, j, state)
        children.push(...nested.blocks)
        j = nested.next
        continue
      }
      if (child.type === 'table_open') {
        const table = convertTable(tokens, j, state)
        children.push(table.block)
        j = table.next
        continue
      }
      if (child.type === 'heading_open') {
        const close = findMatching(tokens, j)
        const inline = tokens[j + 1]
        const nodes =
          inline?.type === 'inline' ? convertInline(inline.children, state, true) : []
        const heading = headingBlock(state, Number(child.tag.replace('h', '')) || 2, nodes)
        if (heading) children.push(heading)
        j = close + 1
        continue
      }
      j += 1
    }

    blocks.push(makeBlock(state, itemType, {}, content, children))
    i = itemEnd + 1
  }

  return { blocks, next: end + 1 }
}

function convertBlockquote(tokens: MdToken[], start: number, state: ConversionState): {
  blocks: ArticleBlock[]
  next: number
} {
  const end = findMatching(tokens, start)
  const textNodes: ObsidianInlineNode[] = []
  const extra: ArticleBlock[] = []
  let j = start + 1

  const appendText = (nodes: ObsidianInlineNode[]): void => {
    if (!nodes.length) return
    if (textNodes.length) textNodes.push({ type: 'text', text: ' ', styles: {} })
    textNodes.push(...nodes)
  }

  while (j < end) {
    const token = tokens[j]
    if (token.type === 'paragraph_open') {
      const close = findMatching(tokens, j)
      const inline = tokens[j + 1]
      if (inline?.type === 'inline') {
        appendText(convertInline(inline.children, state, true))
      }
      j = close + 1
      continue
    }
    if (token.type === 'heading_open') {
      const close = findMatching(tokens, j)
      const inline = tokens[j + 1]
      if (inline?.type === 'inline') {
        appendText(convertInline(inline.children, state, true))
      }
      j = close + 1
      continue
    }
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      const nested = convertList(tokens, j, state)
      extra.push(...nested.blocks)
      j = nested.next
      continue
    }
    if (token.type === 'blockquote_open') {
      const nested = convertBlockquote(tokens, j, state)
      extra.push(...nested.blocks)
      j = nested.next
      continue
    }
    if (token.type === 'fence' || token.type === 'code_block') {
      extra.push(codeBlock(state, token))
      j += 1
      continue
    }
    if (token.type === 'table_open') {
      const table = convertTable(tokens, j, state)
      extra.push(table.block)
      j = table.next
      continue
    }
    j += 1
  }

  const blocks: ArticleBlock[] = []
  if (hasVisibleContent(textNodes)) {
    const plain = inlinePlainText(textNodes)
    const variant = /⚠|важн/i.test(plain)
      ? 'important'
      : /вниман|осторожн|опасн/i.test(plain)
        ? 'warning'
        : 'info'
    let content = stripLeadingEmoji(textNodes)
    if (variant !== 'info') content = stripLeadingLabelText(content)
    content = trimLeadingWhitespace(content)
    if (hasVisibleContent(content)) {
      blocks.push(makeBlock(state, 'callout', { variant }, cleanInline(content), []))
    }
  }
  blocks.push(...extra)
  return { blocks, next: end + 1 }
}

interface TableCell {
  textAlign: string
  content: Array<ObsidianTextNode | ObsidianLinkNode>
}

function convertTable(tokens: MdToken[], start: number, state: ConversionState): {
  block: ArticleBlock
  next: number
} {
  const end = findMatching(tokens, start)
  const rows: Array<{ cells: TableCell[] }> = []
  let j = start + 1

  while (j < end) {
    const token = tokens[j]
    if (token.type !== 'tr_open') {
      j += 1
      continue
    }
    const rowEnd = findMatching(tokens, j)
    const cells: TableCell[] = []
    let k = j + 1
    while (k < rowEnd) {
      const cellToken = tokens[k]
      if (cellToken.type !== 'th_open' && cellToken.type !== 'td_open') {
        k += 1
        continue
      }
      const cellEnd = findMatching(tokens, k)
      const inline = tokens[k + 1]
      const nodes =
        inline?.type === 'inline'
          ? convertInline(inline.children, state, true)
          : []
      cells.push({ textAlign: 'left', content: cleanInline(imagesToLinks(nodes)) })
      k = cellEnd + 1
    }
    rows.push({ cells })
    j = rowEnd + 1
  }

  const block = makeBlock(
    state,
    'table',
    {},
    { type: 'tableContent', rows },
    []
  )
  return { block, next: end + 1 }
}

function convertRange(
  tokens: MdToken[],
  start: number,
  end: number,
  state: ConversionState
): ArticleBlock[] {
  const blocks: ArticleBlock[] = []
  let i = start
  while (i < end) {
    const token = tokens[i]
    switch (token.type) {
      case 'heading_open': {
        const close = findMatching(tokens, i)
        const inline = tokens[i + 1]
        const nodes =
          inline?.type === 'inline' ? convertInline(inline.children, state, true) : []
        const heading = headingBlock(state, Number(token.tag.replace('h', '')) || 2, nodes)
        if (heading) blocks.push(heading)
        i = close + 1
        break
      }
      case 'paragraph_open': {
        const close = findMatching(tokens, i)
        const inline = tokens[i + 1]
        const nodes =
          inline?.type === 'inline' ? convertInline(inline.children, state, false) : []
        blocks.push(...paragraphBlocks(state, nodes))
        i = close + 1
        break
      }
      case 'fence':
      case 'code_block':
        blocks.push(codeBlock(state, token))
        i += 1
        break
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const list = convertList(tokens, i, state)
        blocks.push(...list.blocks)
        i = list.next
        break
      }
      case 'blockquote_open': {
        const quote = convertBlockquote(tokens, i, state)
        blocks.push(...quote.blocks)
        i = quote.next
        break
      }
      case 'table_open': {
        const table = convertTable(tokens, i, state)
        blocks.push(table.block)
        i = table.next
        break
      }
      case 'hr':
      case 'html_block':
        i += 1
        break
      default:
        i += 1
        break
    }
  }
  return blocks
}

/**
 * Convert a prepared note (or the fallback representation when only tokens are
 * available) into BlockNote-compatible blocks.
 */
export function convertPreparedToBlocks(
  prepared: PreparedMarkdown,
  ctx: ObsidianConversionContext,
  idPrefix: string
): ArticleBlock[] {
  const state: ConversionState = {
    ctx,
    shift: prepared.minHeadingLevel > 2 ? prepared.minHeadingLevel - 2 : 0,
    counter: 0,
    idPrefix
  }
  return convertRange(prepared.tokens, 0, prepared.tokens.length, state)
}
