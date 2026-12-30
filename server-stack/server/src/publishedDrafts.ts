/**
 * Makes already published articles editable.
 *
 * Older server data may contain HTML + manifest entries but no drafts (the
 * admin panel edits drafts). On startup we create a draft from the published
 * HTML for every manifest article that has none. Existing drafts are never
 * touched; the published HTML is not rewritten.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { readManifest, type Section, type Subsection } from './manifest.js'
import { htmlToArticleBlocks } from './htmlToBlocks.js'

export interface EnsureDraftsReport {
  created: number
  skipped: number
  failed: Array<{ id: string; title: string; error: string }>
}

export interface EnsureSnapshotsReport {
  repaired: number
  failed: Array<{ id: string; error: string }>
}

interface MiniDraft {
  id: string
  title: string
  lead: string
  blocks: unknown[]
  updatedAt: string
  published: boolean
  publishedAt: string
  publishedSnapshot: {
    title: string
    lead: string
    blocks: unknown[]
    htmlFile: string
  }
  sectionId: string
  sectionTitle: string
  sectionIcon: string
  subsectionId: string
  subsectionTitle: string
  htmlFile: string
  sortOrder: number
}

function existingDraftIds(draftsDir: string): Set<string> {
  const ids = new Set<string>()
  mkdirSync(draftsDir, { recursive: true })
  for (const file of readdirSync(draftsDir)) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue
    try {
      const raw = JSON.parse(readFileSync(join(draftsDir, file), 'utf8')) as { id?: string }
      if (raw.id) ids.add(raw.id)
    } catch {
      // ignore malformed drafts
    }
  }
  return ids
}

export function ensureDraftsForPublishedArticles(
  contentDir: string,
  draftsDir: string
): EnsureDraftsReport {
  const report: EnsureDraftsReport = { created: 0, skipped: 0, failed: [] }
  const ids = existingDraftIds(draftsDir)
  const manifest = readManifest(contentDir)

  const processItems = (
    section: Section,
    subsection: Subsection | undefined,
    items: Array<{ id: string; title: string; type: string; htmlFile?: string }>,
    index: number
  ): void => {
    if (ids.has(items[index].id)) return
    if (items[index].type !== 'article' || !items[index].htmlFile) return
    const item = items[index]
    try {
      const htmlPath = join(contentDir, item.htmlFile as string)
      if (!existsSync(htmlPath)) {
        report.skipped += 1
        return
      }
      const html = readFileSync(htmlPath, 'utf8')
      const converted = htmlToArticleBlocks(html, {
        contentDir,
        idPrefix: item.id
      })
      if (converted.blocks.length === 0) {
        report.skipped += 1
        return
      }
      const publishedAt = statSync(htmlPath).mtime.toISOString()
      const title = item.title || converted.title
      const draft: MiniDraft = {
        id: item.id,
        title,
        lead: converted.lead,
        blocks: converted.blocks,
        updatedAt: publishedAt,
        published: true,
        publishedAt,
        publishedSnapshot: {
          title,
          lead: converted.lead,
          blocks: converted.blocks,
          htmlFile: item.htmlFile as string
        },
        sectionId: section.id,
        sectionTitle: section.title,
        sectionIcon: section.icon ?? 'book',
        subsectionId: subsection?.id ?? '',
        subsectionTitle: subsection?.title ?? '',
        htmlFile: item.htmlFile as string,
        sortOrder: index
      }
      writeFileSync(join(draftsDir, `${item.id}.json`), JSON.stringify(draft, null, 2), 'utf8')
      ids.add(item.id)
      report.created += 1
    } catch (error) {
      report.failed.push({
        id: item.id,
        title: item.title,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  for (const section of manifest.sections) {
    if (section.subsections?.length) {
      for (const subsection of section.subsections) {
        for (let index = 0; index < subsection.items.length; index++) {
          processItems(section, subsection, subsection.items, index)
        }
      }
    }
    if (section.items?.length) {
      for (let index = 0; index < section.items.length; index++) {
        processItems(section, undefined, section.items, index)
      }
    }
  }

  return report
}

function publishedHtmlFiles(contentDir: string): Map<string, string> {
  const files = new Map<string, string>()
  try {
    const manifest = readManifest(contentDir)
    for (const section of manifest.sections) {
      const items = [
        ...(section.items ?? []),
        ...(section.subsections ?? []).flatMap((subsection) => subsection.items ?? [])
      ]
      for (const item of items) {
        if (item.type === 'article' && item.htmlFile) files.set(item.id, item.htmlFile)
      }
    }
  } catch {
    // A missing manifest is handled by the caller; fall back to draft.htmlFile.
  }
  return files
}

/**
 * Restores the "published version" snapshot for drafts that lost it.
 *
 * A draft can have published HTML but no snapshot: older data, or a draft saved
 * before the save route started preserving it. Without the snapshot the admin
 * cannot discard unpublished changes. Rebuild it from the HTML that clients
 * actually receive; existing snapshots and draft content are never touched.
 */
export function ensurePublishedSnapshotsFromHtml(
  contentDir: string,
  draftsDir: string
): EnsureSnapshotsReport {
  const report: EnsureSnapshotsReport = { repaired: 0, failed: [] }
  if (!existsSync(draftsDir)) return report
  const manifestFiles = publishedHtmlFiles(contentDir)

  for (const file of readdirSync(draftsDir)) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue
    const path = join(draftsDir, file)
    let draft: (MiniDraft & Record<string, unknown>) | undefined
    try {
      draft = JSON.parse(readFileSync(path, 'utf8')) as typeof draft
    } catch {
      continue
    }
    if (
      !draft?.id ||
      draft.published !== true ||
      !draft.publishedAt ||
      draft.publishedSnapshot
    ) {
      continue
    }

    const manifestFile = manifestFiles.get(draft.id)
    const htmlFile =
      manifestFile && existsSync(join(contentDir, manifestFile))
        ? manifestFile
        : draft.htmlFile && existsSync(join(contentDir, draft.htmlFile))
          ? draft.htmlFile
          : undefined
    if (!htmlFile) {
      report.failed.push({
        id: draft.id,
        error: `Published HTML not found (${draft.htmlFile || 'no file'})`
      })
      continue
    }

    try {
      const converted = htmlToArticleBlocks(
        readFileSync(join(contentDir, htmlFile), 'utf8'),
        { contentDir, idPrefix: draft.id }
      )
      if (converted.blocks.length === 0) {
        report.failed.push({
          id: draft.id,
          error: `Published HTML has no editable blocks (${htmlFile})`
        })
        continue
      }
      const publishedSnapshot = {
        title: converted.title || draft.title,
        lead: converted.lead,
        blocks: converted.blocks,
        htmlFile
      }
      writeFileSync(
        path,
        JSON.stringify({ ...draft, publishedSnapshot }, null, 2),
        'utf8'
      )
      report.repaired += 1
    } catch (error) {
      report.failed.push({
        id: draft.id,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return report
}
