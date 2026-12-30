/**
 * Imports Obsidian Markdown into NVI Hub's server-side article store.
 *
 * Result of an import:
 *   - drafts in `drafts/` (editable in the admin panel, publishable as usual);
 *   - published HTML in `content/`;
 *   - manifest items under the "Инструкции" section.
 *
 * The import is deliberately *safe to repeat*:
 *   - unchanged notes are skipped;
 *   - changes made in the admin panel are never overwritten (a conflict is
 *     reported instead);
 *   - hierarchy changes made in the admin panel are preserved on later
 *     imports;
 *   - deleted notes are removed only when their article was not edited on the
 *     server.
 */
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import { withBase } from '../base-path.js'
import { renderPublishedArticleHtml } from '../articleMedia.js'
import {
  readManifest,
  removeArticleFromManifest,
  reorderSubsectionsInManifest,
  upsertArticleInManifest,
  type Manifest,
  type ManifestItem,
  type Section,
  type Subsection
} from '../manifest.js'
import type { BNBlock } from '../html-renderer.js'
import { titleToHtmlFile } from '../utils.js'
import {
  convertPreparedToBlocks,
  hashArticleContent,
  hashMarkdownSource,
  prepareMarkdown,
  type ArticleBlock,
  type ObsidianConversionContext,
  type ObsidianLinkTarget,
  type PreparedMarkdown
} from './markdown.js'
import {
  OBSIDIAN_DUPLICATE_RULES,
  OBSIDIAN_FALLBACK_SUBSECTION,
  OBSIDIAN_SECTION,
  OBSIDIAN_SUBSECTIONS,
  findDuplicateRule,
  findNoteRule,
  noteRuleIndex,
  subsectionTitle
} from './structure.js'
import { ASSET_EXTENSIONS, ASSET_MIME, IMAGE_EXTENSIONS } from './vault.js'

export interface ObsidianSourceMeta {
  kind: 'obsidian'
  path: string
  hash: string
  importedAt: string
  importedContentHash: string
}

export interface ObsidianDraft {
  id: string
  title: string
  lead: string
  blocks: ArticleBlock[]
  updatedAt: string
  published: boolean
  publishedAt: string | null
  publishedSnapshot?: {
    title: string
    lead: string
    blocks: ArticleBlock[]
    htmlFile: string
  }
  sectionId: string
  sectionTitle: string
  sectionIcon: string
  subsectionId: string
  subsectionTitle: string
  htmlFile: string
  sortOrder?: number
  source?: ObsidianSourceMeta
}

export interface ObsidianImportPayload {
  files: Array<{ path: string; content: string; modifiedAt?: string }>
  assets: Array<{ path: string; dataUrl: string }>
  force?: boolean
}

export interface ObsidianImportOptions {
  draftsDir: string
  contentDir: string
  publicBaseUrl: string
  force?: boolean
}

export type ObsidianImportAction =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'removed'
  | 'conflict'
  | 'error'
  | 'ignored'

export interface ObsidianImportReport {
  ok: boolean
  startedAt: string
  finishedAt: string
  created: number
  updated: number
  unchanged: number
  removed: number
  conflicts: Array<{ note: string; reason: string }>
  errors: Array<{ note: string; message: string }>
  ignored: string[]
  articles: Array<{
    note: string
    title: string
    id: string
    action: ObsidianImportAction
  }>
  sectionId: string
}

const IMPORT_MARKER = '.obsidian-imported'

interface ManifestEntry {
  item: ManifestItem
  section: Section
  subsection?: Subsection
}

interface StoredAssetTarget {
  url: string
  image: boolean
}

function normalizeNotePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

function noteNameFromPath(path: string): string {
  const normalized = normalizeNotePath(path)
  const file = normalized.slice(normalized.lastIndexOf('/') + 1)
  return file.replace(/\.md$/i, '')
}

function articleIdForPath(path: string): string {
  const digest = createHash('sha1').update(normalizeNotePath(path).toLowerCase()).digest('hex')
  return `obsidian-${digest.slice(0, 12)}`
}

function findManifestEntry(manifest: Manifest, id: string): ManifestEntry | null {
  for (const section of manifest.sections) {
    for (const item of section.items ?? []) {
      if (item.id === id) return { item, section }
    }
    for (const subsection of section.subsections ?? []) {
      for (const item of subsection.items) {
        if (item.id === id) return { item, section, subsection }
      }
    }
  }
  return null
}

function findManifestItemByTitle(manifest: Manifest, title: string): ManifestItem | null {
  const wanted = title.trim().toLowerCase()
  for (const section of manifest.sections) {
    for (const item of section.items ?? []) {
      if (item.title.trim().toLowerCase() === wanted) return item
    }
    for (const subsection of section.subsections ?? []) {
      for (const item of subsection.items) {
        if (item.title.trim().toLowerCase() === wanted) return item
      }
    }
  }
  return null
}

function readDrafts(draftsDir: string): Map<string, ObsidianDraft> {
  mkdirSync(draftsDir, { recursive: true })
  const drafts = new Map<string, ObsidianDraft>()
  for (const file of readdirSync(draftsDir)) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue
    try {
      const parsed = JSON.parse(readFileSync(join(draftsDir, file), 'utf8')) as ObsidianDraft
      if (parsed?.id) drafts.set(parsed.id, parsed)
    } catch {
      // Ignore malformed drafts: they are not ours and must not block import.
    }
  }
  return drafts
}

function writeDraft(draftsDir: string, draft: ObsidianDraft): void {
  mkdirSync(draftsDir, { recursive: true })
  writeFileSync(join(draftsDir, `${draft.id}.json`), JSON.stringify(draft, null, 2), 'utf8')
}

function ensureSection(manifest: Manifest): Section {
  let section = manifest.sections.find((item) => item.id === OBSIDIAN_SECTION.id)
  if (!section) {
    section = {
      id: OBSIDIAN_SECTION.id,
      title: OBSIDIAN_SECTION.title,
      icon: OBSIDIAN_SECTION.icon,
      subsections: []
    }
    manifest.sections.push(section)
  }
  if (!section.subsections) section.subsections = []
  return section
}

function ensureSubsection(
  section: Section,
  id: string,
  title: string,
  updateTitle: boolean
): Subsection {
  let subsection = section.subsections?.find((item) => item.id === id)
  if (!subsection) {
    subsection = { id, title, items: [] }
    section.subsections?.push(subsection)
  } else if (updateTitle && subsection.title !== title) {
    subsection.title = title
  }
  return subsection
}

function usedHtmlFiles(
  manifest: Manifest,
  drafts: Map<string, ObsidianDraft>,
  excludeId: string
): Set<string> {
  const used = new Set<string>()
  for (const section of manifest.sections) {
    for (const item of section.items ?? []) {
      if (item.id !== excludeId && item.htmlFile) used.add(item.htmlFile.toLowerCase())
    }
    for (const subsection of section.subsections ?? []) {
      for (const item of subsection.items) {
        if (item.id !== excludeId && item.htmlFile) used.add(item.htmlFile.toLowerCase())
      }
    }
  }
  for (const draft of drafts.values()) {
    if (draft.id !== excludeId && draft.htmlFile) used.add(draft.htmlFile.toLowerCase())
  }
  return used
}

function chooseHtmlFile(title: string, id: string, used: Set<string>, preferred?: string): string {
  if (preferred && !used.has(preferred.toLowerCase())) return preferred
  const first = titleToHtmlFile(title, id)
  if (!used.has(first.toLowerCase())) return first
  const suffix = id.replace(/^obsidian-/, '').slice(0, 8) || id
  const second = titleToHtmlFile(`${title}-${suffix}`, id)
  if (!used.has(second.toLowerCase())) return second
  const stem = second.replace(/\.html$/i, '')
  let index = 2
  while (used.has(`${stem}-${index}.html`.toLowerCase())) index += 1
  return `${stem}-${index}.html`
}

function noteKey(name: string): string {
  return name.trim().toLowerCase()
}

function contentHashOf(draft: Pick<ObsidianDraft, 'title' | 'blocks'>): string {
  return hashArticleContent(draft.title, draft.blocks)
}

function isServerEdited(draft: ObsidianDraft): boolean {
  const source = draft.source
  if (!source || source.kind !== 'obsidian' || !source.importedContentHash) return true
  return source.importedContentHash !== contentHashOf(draft)
}

function atomicPublish(
  draft: ObsidianDraft,
  manifest: Manifest,
  contentDir: string,
  previousVersion: number,
  previousHtmlFile: string | undefined
): void {
  const html = renderPublishedArticleHtml(
    draft.title,
    draft.lead,
    draft.blocks as unknown as BNBlock[],
    contentDir
  )
  mkdirSync(contentDir, { recursive: true })
  writeFileSync(join(contentDir, draft.htmlFile), html, 'utf8')

  removeArticleFromManifest(manifest, draft.id)
  upsertArticleInManifest(manifest, {
    id: draft.id,
    title: draft.title,
    htmlFile: draft.htmlFile,
    sectionId: draft.sectionId,
    sectionTitle: draft.sectionTitle,
    sectionIcon: draft.sectionIcon,
    subsectionId: draft.subsectionId || undefined,
    subsectionTitle: draft.subsectionTitle || undefined
  })
  const entry = findManifestEntry(manifest, draft.id)
  if (entry) {
    entry.item.version = previousVersion > 0 ? previousVersion + 1 : 1
  }

  if (previousHtmlFile && previousHtmlFile !== draft.htmlFile) {
    const oldPath = join(contentDir, previousHtmlFile)
    if (existsSync(oldPath)) rmSync(oldPath, { force: true })
  }
}

function hashHeadingKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

function storeAssets(
  assets: ObsidianImportPayload['assets'],
  contentDir: string,
  publicBaseUrl: string
): { byPath: Map<string, StoredAssetTarget>; byBase: Map<string, StoredAssetTarget> } {
  const uploadsDir = join(contentDir, 'uploads')
  mkdirSync(uploadsDir, { recursive: true })
  const origin = publicBaseUrl.replace(/\/+$/, '')
  const byPath = new Map<string, StoredAssetTarget>()
  const byBase = new Map<string, StoredAssetTarget>()

  for (const asset of assets) {
    const path = normalizeNotePath(asset.path)
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    if (!ASSET_EXTENSIONS.has(ext)) continue
    const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/s.exec(asset.dataUrl)
    if (!match) continue
    let data: Buffer
    try {
      data = Buffer.from(match[2], 'base64')
    } catch {
      continue
    }
    if (!data.length) continue
    const digest = createHash('sha1').update(data).digest('hex').slice(0, 12)
    const filename = `obsidian-${digest}.${ext}`
    const filePath = join(uploadsDir, filename)
    if (!existsSync(filePath)) writeFileSync(filePath, data)
    const target: StoredAssetTarget = {
      url: `${origin}${withBase(`/content/uploads/${filename}`)}`,
      image: IMAGE_EXTENSIONS.has(ext)
    }
    byPath.set(path.toLowerCase(), target)
    const base = basename(path).toLowerCase()
    if (!byBase.has(base)) byBase.set(base, target)
  }
  return { byPath, byBase }
}

interface PreparedEntry {
  path: string
  noteName: string
  prepared: PreparedMarkdown
  hash: string
  title: string
  articleId: string
  ruleSubsectionId: string
  target: ObsidianLinkTarget
}

export function importObsidianPayload(
  payload: ObsidianImportPayload,
  options: ObsidianImportOptions
): ObsidianImportReport {
  const startedAt = new Date().toISOString()
  const report: ObsidianImportReport = {
    ok: true,
    startedAt,
    finishedAt: startedAt,
    created: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    conflicts: [],
    errors: [],
    ignored: [],
    articles: [],
    sectionId: OBSIDIAN_SECTION.id
  }
  const finish = (): ObsidianImportReport => {
    report.finishedAt = new Date().toISOString()
    report.ok = report.errors.length === 0
    return report
  }

  const { draftsDir, contentDir } = options
  const publicBaseUrl = options.publicBaseUrl
  const files = payload.files
    .filter((file) => file.path.toLowerCase().endsWith('.md'))
    .map((file) => ({ path: normalizeNotePath(file.path), content: file.content }))

  if (files.length === 0) {
    report.errors.push({ note: '', message: 'В папке Obsidian не найдено ни одной заметки .md — импорт отменён' })
    return finish()
  }

  let manifest = readManifest(contentDir)
  const manifestBefore = JSON.stringify(manifest)
  const markerPath = join(draftsDir, IMPORT_MARKER)
  const firstImport = !existsSync(markerPath)
  const drafts = readDrafts(draftsDir)

  // Duplicate rules point at an already published, more detailed article.
  // If it exists we do not import the note, but links to the note still work.
  const duplicateTargets = new Map<string, { articleId: string; title: string }>()
  for (const rule of OBSIDIAN_DUPLICATE_RULES) {
    const existing = findManifestItemByTitle(manifest, rule.existingTitle)
    if (existing) duplicateTargets.set(noteKey(rule.note), { articleId: existing.id, title: existing.title })
  }

  const assets = storeAssets(payload.assets, contentDir, publicBaseUrl)
  const findAsset = (name: string): StoredAssetTarget | null => {
    const cleaned = normalizeNotePath(name.trim())
    const lower = cleaned.toLowerCase()
    return assets.byPath.get(lower) ?? assets.byBase.get(basename(lower)) ?? null
  }

  const entries = new Map<string, PreparedEntry>()
  const candidates: PreparedEntry[] = []
  for (const file of files) {
    const noteName = noteNameFromPath(file.path)
    const key = noteKey(noteName)
    if (entries.has(key)) continue

    const prepared = prepareMarkdown(file.content)
    const duplicate = findDuplicateRule(noteName)
    const existingDuplicate = duplicateTargets.get(key)
    const rule = findNoteRule(noteName)
    const fallbackDuplicatePlacement = duplicate
      ? { subsectionId: duplicate.subsectionId, title: duplicate.title }
      : undefined
    const articleId = existingDuplicate
      ? existingDuplicate.articleId
      : articleIdForPath(file.path)
    const title = existingDuplicate
      ? existingDuplicate.title
      : rule?.title ?? fallbackDuplicatePlacement?.title ?? noteName
    const anchorByHeading = new Map<string, string>()
    for (const heading of prepared.headings) {
      const headingKey = hashHeadingKey(heading.text)
      if (!anchorByHeading.has(headingKey)) anchorByHeading.set(headingKey, heading.slug)
    }
    const blockAnchors = new Map<string, { slug: string; heading: string }>()
    for (const anchor of prepared.anchors) {
      const heading = [...prepared.headings].reverse().find((item) => item.line <= anchor.line)
      blockAnchors.set(anchor.id, { slug: heading?.slug ?? '', heading: heading?.text ?? '' })
    }
    const target: ObsidianLinkTarget = { articleId, title, anchorByHeading, blockAnchors }
    const entry: PreparedEntry = {
      path: file.path,
      noteName,
      prepared,
      hash: hashMarkdownSource(file.content),
      title,
      articleId,
      ruleSubsectionId:
        rule?.subsectionId ?? fallbackDuplicatePlacement?.subsectionId ?? OBSIDIAN_FALLBACK_SUBSECTION.id,
      target
    }
    entries.set(key, entry)
    if (!existingDuplicate) candidates.push(entry)
  }

  const findNote = (name: string): ObsidianLinkTarget | null => {
    const cleaned = name.trim().replace(/\.md$/i, '')
    return entries.get(noteKey(cleaned))?.target ?? null
  }

  const section = ensureSection(manifest)
  if (firstImport) {
    // Establish the planned information architecture once. Later imports keep
    // any renames / reordering made in the admin panel.
    for (const definition of OBSIDIAN_SUBSECTIONS) {
      ensureSubsection(section, definition.id, definition.title, true)
    }
    const configuredIds = OBSIDIAN_SUBSECTIONS.map((item) => item.id)
    const remainingIds = (section.subsections ?? [])
      .map((item) => item.id)
      .filter((id) => !configuredIds.includes(id))
    reorderSubsectionsInManifest(manifest, section.id, [...configuredIds, ...remainingIds])
  } else {
    for (const definition of OBSIDIAN_SUBSECTIONS) {
      if (!section.subsections?.some((item) => item.id === definition.id)) {
        ensureSubsection(section, definition.id, definition.title, false)
      }
    }
  }

  const candidateIds = new Set(candidates.map((entry) => entry.articleId))
  const sortedCandidates = [...candidates].sort((a, b) => {
    const orderA = noteRuleIndex(a.noteName)
    const orderB = noteRuleIndex(b.noteName)
    if (orderA !== orderB) return orderA - orderB
    return a.path.localeCompare(b.path, 'ru')
  })

  for (const entry of sortedCandidates) {
    try {
      const existing = drafts.get(entry.articleId)
      const ctx: ObsidianConversionContext = {
        current: entry.target,
        findNote,
        findAsset
      }

      if (existing) {
        if (!existing.source || existing.source.kind !== 'obsidian') {
          report.conflicts.push({
            note: entry.noteName,
            reason: 'Статья с таким ID уже существует и не импортирована из Obsidian'
          })
          report.articles.push({
            note: entry.noteName,
            title: entry.title,
            id: entry.articleId,
            action: 'conflict'
          })
          continue
        }
        if (!options.force && existing.source.hash === entry.hash) {
          report.unchanged += 1
          report.articles.push({
            note: entry.noteName,
            title: entry.title,
            id: entry.articleId,
            action: 'unchanged'
          })
          continue
        }
        if (!options.force && isServerEdited(existing)) {
          report.conflicts.push({
            note: entry.noteName,
            reason: 'Статья изменена в серверной части — импорт не перезаписывает правки'
          })
          report.articles.push({
            note: entry.noteName,
            title: entry.title,
            id: entry.articleId,
            action: 'conflict'
          })
          continue
        }
      }

      const blocks = convertPreparedToBlocks(entry.prepared, ctx, entry.articleId)

      // Placement: for a new article follow the structure plan; for an
      // existing one preserve the hierarchy chosen in the admin panel.
      let placementSection: Section = section
      let placementSubsection: Subsection | null = null
      if (existing) {
        const currentEntry = findManifestEntry(manifest, entry.articleId)
        if (currentEntry?.section && currentEntry.subsection) {
          placementSection = currentEntry.section
          placementSubsection = currentEntry.subsection
        } else if (currentEntry?.section && currentEntry.section.id === existing.sectionId && !existing.subsectionId) {
          placementSection = currentEntry.section
        }
      }
      if (!placementSubsection) {
        const subId = existing?.subsectionId || entry.ruleSubsectionId
        placementSubsection = ensureSubsection(
          placementSection,
          subId,
          subsectionTitle(subId) ?? existing?.subsectionTitle ?? subId,
          false
        )
      }

      const title = entry.title
      const used = usedHtmlFiles(manifest, drafts, entry.articleId)
      const htmlFile = chooseHtmlFile(
        title,
        entry.articleId,
        used,
        existing && existing.title === title ? existing.htmlFile : undefined
      )
      const previousVersion = findManifestEntry(manifest, entry.articleId)?.item.version ?? 0
      const now = new Date().toISOString()

      const draft: ObsidianDraft = existing
        ? {
            ...existing,
            title,
            blocks,
            htmlFile,
            sectionId: placementSection.id,
            sectionTitle: placementSection.title,
            sectionIcon: placementSection.icon ?? 'book',
            subsectionId: placementSubsection.id,
            subsectionTitle: placementSubsection.title,
            updatedAt: now,
            source: {
              kind: 'obsidian',
              path: entry.path,
              hash: entry.hash,
              importedAt: now,
              importedContentHash: hashArticleContent(title, blocks)
            }
          }
        : {
            id: entry.articleId,
            title,
            lead: '',
            blocks,
            updatedAt: now,
            published: false,
            publishedAt: null,
            sectionId: placementSection.id,
            sectionTitle: placementSection.title,
            sectionIcon: placementSection.icon ?? 'book',
            subsectionId: placementSubsection.id,
            subsectionTitle: placementSubsection.title,
            htmlFile,
            source: {
              kind: 'obsidian',
              path: entry.path,
              hash: entry.hash,
              importedAt: now,
              importedContentHash: hashArticleContent(title, blocks)
            }
          }

      atomicPublish(draft, manifest, contentDir, previousVersion, existing?.htmlFile)

      const entryAfterPublish = findManifestEntry(manifest, draft.id)
      const publishedAt = new Date().toISOString()
      draft.published = true
      draft.publishedAt = publishedAt
      draft.updatedAt = publishedAt
      draft.publishedSnapshot = {
        title: draft.title,
        lead: draft.lead,
        blocks: draft.blocks,
        htmlFile: draft.htmlFile
      }
      if (typeof draft.sortOrder !== 'number') {
        let index = entryAfterPublish?.subsection
          ? entryAfterPublish.subsection.items.findIndex((item) => item.id === draft.id)
          : entryAfterPublish?.section.items?.findIndex((item) => item.id === draft.id) ?? 0
        if (index < 0) index = 0
        draft.sortOrder = index
      }
      writeDraft(draftsDir, draft)
      drafts.set(draft.id, draft)
      if (existing) report.updated += 1
      else report.created += 1
      report.articles.push({
        note: entry.noteName,
        title,
        id: draft.id,
        action: existing ? 'updated' : 'created'
      })
    } catch (error) {
      report.errors.push({
        note: entry.noteName,
        message: error instanceof Error ? error.message : String(error)
      })
      report.articles.push({
        note: entry.noteName,
        title: entry.title,
        id: entry.articleId,
        action: 'error'
      })
    }
  }

  // Notes that are present only in the vault but intentionally covered by an
  // existing article are reported as ignored, without touching the article.
  for (const file of files) {
    const noteName = noteNameFromPath(file.path)
    if (duplicateTargets.has(noteKey(noteName))) report.ignored.push(noteName)
  }

  // Remove imported articles whose notes disappeared. Admin-edited articles
  // are kept and reported as conflicts.
  for (const draft of [...drafts.values()]) {
    if (draft.source?.kind !== 'obsidian') continue
    if (candidateIds.has(draft.id)) continue
    if (!options.force && isServerEdited(draft)) {
      report.conflicts.push({
        note: draft.source.path,
        reason: 'Заметка удалена из Obsidian, но статья изменена в серверной части — статья сохранена'
      })
      report.articles.push({
        note: draft.source.path,
        title: draft.title,
        id: draft.id,
        action: 'conflict'
      })
      continue
    }
    try {
      rmSync(join(draftsDir, `${draft.id}.json`), { force: true })
      const htmlPath = join(contentDir, draft.htmlFile)
      if (draft.htmlFile && existsSync(htmlPath)) rmSync(htmlPath, { force: true })
      removeArticleFromManifest(manifest, draft.id)
      drafts.delete(draft.id)
      report.removed += 1
      report.articles.push({
        note: draft.source.path,
        title: draft.title,
        id: draft.id,
        action: 'removed'
      })
    } catch (error) {
      report.errors.push({
        note: draft.source.path,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  if (JSON.stringify(manifest) !== manifestBefore) {
    manifest.version = (manifest.version ?? 0) + 1
    writeFileSync(join(contentDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  }
  if (firstImport && report.errors.length === 0) {
    mkdirSync(draftsDir, { recursive: true })
    writeFileSync(markerPath, `${new Date().toISOString()}\n`, 'utf8')
  }

  return finish()
}
