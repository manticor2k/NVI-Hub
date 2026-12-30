import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensurePublishedSnapshotsFromHtml } from './publishedDrafts.js'

test('missing published snapshots are rebuilt from the published HTML', () => {
  const root = mkdtempSync(join(tmpdir(), 'nvi-snapshots-'))
  const contentDir = join(root, 'content')
  const draftsDir = join(root, 'drafts')
  mkdirSync(contentDir, { recursive: true })
  mkdirSync(draftsDir, { recursive: true })
  try {
    writeFileSync(
      join(contentDir, 'manifest.json'),
      JSON.stringify({
        version: 7,
        sections: [
          {
            id: 'instructions',
            title: 'Инструкции',
            subsections: [
              {
                id: 'server',
                title: 'Сервер',
                items: [
                  {
                    id: 'article-1',
                    title: 'Статья',
                    type: 'article',
                    htmlFile: 'published-name.html',
                    version: 1
                  }
                ]
              }
            ]
          }
        ]
      }),
      'utf8'
    )
    writeFileSync(
      join(contentDir, 'published-name.html'),
      [
        '<h1>Статья</h1>',
        '<p class="lead">Лид опубликованной версии</p>',
        '<section class="article-section-card"><p>Текст из приложения</p></section>'
      ].join('\n'),
      'utf8'
    )

    const draftPath = join(draftsDir, 'article-1.json')
    const draft = {
      id: 'article-1',
      title: 'Статья',
      lead: '',
      // The unpublished draft was emptied; the snapshot must not copy this.
      blocks: [{ id: 'empty', type: 'paragraph', props: {}, content: [], children: [] }],
      updatedAt: '2026-12-31T00:56:53.000Z',
      published: true,
      publishedAt: '2026-12-31T00:56:27.000Z',
      sectionId: 'instructions',
      sectionTitle: 'Инструкции',
      sectionIcon: 'book',
      subsectionId: 'server',
      subsectionTitle: 'Сервер',
      htmlFile: 'published-name.html'
    }
    writeFileSync(draftPath, JSON.stringify(draft, null, 2), 'utf8')

    const report = ensurePublishedSnapshotsFromHtml(contentDir, draftsDir)
    assert.deepEqual(report, { repaired: 1, failed: [] })

    const after = JSON.parse(readFileSync(draftPath, 'utf8'))
    assert.equal(after.publishedSnapshot.title, 'Статья')
    assert.equal(after.publishedSnapshot.lead, 'Лид опубликованной версии')
    assert.equal(after.publishedSnapshot.htmlFile, 'published-name.html')
    assert.ok(after.publishedSnapshot.blocks.length > 0)
    assert.ok(
      JSON.stringify(after.publishedSnapshot.blocks).includes('Текст из приложения')
    )
    // Draft edits stay untouched until the admin discards them.
    assert.equal(after.blocks.length, 1)
    assert.equal(after.updatedAt, draft.updatedAt)

    const second = ensurePublishedSnapshotsFromHtml(contentDir, draftsDir)
    assert.deepEqual(second, { repaired: 0, failed: [] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
