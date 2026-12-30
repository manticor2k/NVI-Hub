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
