import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { htmlToArticleBlocks } from './htmlToBlocks.js'

const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString('base64')

test('published HTML is converted back to editable blocks', () => {
  const contentDir = mkdtempSync(join(tmpdir(), 'nvi-html-'))
  try {
    const html = [
      '<h1>Заголовок статьи</h1>',
      '<p class="lead">Короткое описание</p>',
      '<section class="article-section-card">',
      '<h3 id="section">Раздел</h3>',
      '<p>Текст <strong>жирный</strong> и <code>код</code></p>',
      '<ul class="article-task-list"><li>Родитель<ul class="article-task-list"><li>Ребёнок</li></ul></li></ul>',
      '<pre><code class="language-bash">docker compose up -d</code></pre>',
      '<blockquote class="article-callout article-callout--important">',
      '<svg class="article-callout__icon"></svg><span class="article-callout__label">Важно</span>',
      '<div class="article-callout__body">Проверьте интернет</div></blockquote>',
      '<div class="article-table-wrap"><table><thead><tr><th>Колонка</th></tr></thead>',
      '<tbody><tr><td>Значение</td></tr></tbody></table></div>',
      `<div class="article-image-wrap"><img src="data:image/png;base64,${PNG_BASE64}" style="width:240px" /><figcaption>Подпись</figcaption></div>`,
      '</section>'
    ].join('\n')
    const result = htmlToArticleBlocks(html, { contentDir, idPrefix: 'article-1' })
    assert.equal(result.title, 'Заголовок статьи')
    assert.equal(result.lead, 'Короткое описание')
    assert.deepEqual(
      result.blocks.map((block) => block.type),
      ['heading', 'paragraph', 'bulletListItem', 'codeBlock', 'callout', 'table', 'image']
    )
    assert.equal(result.blocks[0].props.level, 3)
    assert.equal(result.blocks[2].children[0].type, 'bulletListItem')
    assert.equal(result.blocks[3].props.language, 'bash')
    assert.equal(result.blocks[4].props.variant, 'important')
    const tableRows = (result.blocks[5].content as { rows: Array<{ cells: unknown[] }> }).rows
    assert.equal(tableRows.length, 2)
    assert.equal(result.blocks[6].props.width, 240)
    assert.equal(result.blocks[6].props.caption, 'Подпись')
    assert.match(String(result.blocks[6].props.url), /^\/content\/uploads\/legacy-[0-9a-f]+\.png$/)
    assert.ok(readdirSync(join(contentDir, 'uploads')).some((name) => name.endsWith('.png')))
    assert.ok(existsSync(join(contentDir, 'uploads')))
  } finally {
    rmSync(contentDir, { recursive: true, force: true })
  }
})
