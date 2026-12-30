import type { ContentItem } from '../shared/types'

/**
 * Articles to download: new or updated versions, and also entries whose local
 * HTML file is missing even though the manifest version matches.
 */
export function selectContentDownloads(
  remoteItems: ContentItem[],
  localVersions: ReadonlyMap<string, number>,
  hasLocalFile: (htmlFile: string) => boolean
): ContentItem[] {
  return remoteItems.filter((item) => {
    if (!item.htmlFile) return false
    const localVersion = localVersions.get(item.id)
    if (localVersion === undefined || localVersion < item.version) return true
    return !hasLocalFile(item.htmlFile)
  })
}
