import { describe, expect, it } from 'vitest'
import { parseInternalArticleHref } from './internal-article-links'

describe('parseInternalArticleHref', () => {
  it('parses an article link', () => {
    expect(parseInternalArticleHref('#article-obsidian-abc123')).toEqual({
      articleId: 'obsidian-abc123'
    })
  })

  it('parses and decodes a heading anchor', () => {
    expect(parseInternalArticleHref('#article-obsidian-abc123/%D0%B7%D0%B0%D0%BF%D1%83%D1%81%D0%BA')).toEqual({
      articleId: 'obsidian-abc123',
      anchor: 'запуск'
    })
  })

  it('ignores external and TOC links', () => {
    expect(parseInternalArticleHref('https://example.com/#article-x')).toBeNull()
    expect(parseInternalArticleHref('#запуск')).toBeNull()
    expect(parseInternalArticleHref('#article-')).toBeNull()
  })
})
