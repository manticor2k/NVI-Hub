/**
 * Links between server-published articles use a fragment-only href:
 *   #article-<articleId>[/<encoded heading anchor>]
 * The renderer intercepts them and switches the selected article locally, so
 * cross-references keep working without a server round-trip.
 */
export interface InternalArticleLink {
  articleId: string
  anchor?: string
}

export function parseInternalArticleHref(href: string): InternalArticleLink | null {
  const match = /^#article-([A-Za-z0-9_-]+)(?:\/([^/?#]+))?$/.exec(href)
  if (!match) return null
  let anchor: string | undefined
  if (match[2]) {
    try {
      anchor = decodeURIComponent(match[2])
    } catch {
      anchor = match[2]
    }
  }
  return { articleId: match[1], ...(anchor ? { anchor } : {}) }
}
