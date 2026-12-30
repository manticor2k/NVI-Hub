import { describe, expect, it } from 'vitest'
import type { ContentItem } from '../shared/types'
import { selectContentDownloads } from './contentSyncPlan'

function article(id: string, version: number, htmlFile = `${id}.html`): ContentItem {
  return { id, title: id, type: 'article', htmlFile, version }
}

describe('selectContentDownloads', () => {
  it('downloads new articles', () => {
    const remote = [article('new', 1)]
    expect(selectContentDownloads(remote, new Map(), () => false)).toEqual(remote)
  })

  it('downloads articles with a newer remote version', () => {
    const remote = [article('updated', 3)]
    expect(selectContentDownloads(remote, new Map([['updated', 2]]), () => true)).toEqual(remote)
  })

  it('skips matching versions when the HTML file exists', () => {
    const remote = [article('same', 2)]
    expect(selectContentDownloads(remote, new Map([['same', 2]]), () => true)).toEqual([])
  })

  it('re-downloads matching versions when the HTML file is missing', () => {
    const remote = [article('missing', 2)]
    expect(selectContentDownloads(remote, new Map([['missing', 2]]), () => false)).toEqual(remote)
  })

  it('does not download tool entries without HTML', () => {
    const remote: ContentItem[] = [
      { id: 'tool', title: 'Tool', type: 'tool', toolId: 'ping', version: 1 },
      { id: 'empty', title: 'Empty', type: 'article', htmlFile: '', version: 1 }
    ]
    expect(selectContentDownloads(remote, new Map(), () => false)).toEqual([])
  })

  it('checks the current remote html file name', () => {
    const remote = [article('renamed', 2, 'new-name.html')]
    const exists = (file: string): boolean => file === 'old-name.html'
    expect(selectContentDownloads(remote, new Map([['renamed', 2]]), exists)).toEqual(remote)
  })
})
