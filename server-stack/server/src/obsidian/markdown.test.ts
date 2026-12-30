import test from 'node:test'
import assert from 'node:assert/strict'
import {
  convertPreparedToBlocks,
  prepareMarkdown,
  type ArticleBlock,
  type ObsidianAssetTarget,
  type ObsidianConversionContext,
  type ObsidianLinkTarget
} from './markdown.js'

function targetFor(
  articleId: string,
  title: string,
  markdown: string
): ObsidianLinkTarget {
  const prepared = prepareMarkdown(markdown)
  const anchorByHeading = new Map<string, string>()
  for (const heading of prepared.headings) {
    const key = heading.text.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!anchorByHeading.has(key)) anchorByHeading.set(key, heading.slug)
  }
  const blockAnchors = new Map<string, { slug: string; heading: string }>()
  for (const anchor of prepared.anchors) {
    const heading = [...prepared.headings].reverse().find((item) => item.line <= anchor.line)
    blockAnchors.set(anchor.id, { slug: heading?.slug ?? '', heading: heading?.text ?? '' })
  }
  return { articleId, title, anchorByHeading, blockAnchors }
}

function makeContext(
  current: ObsidianLinkTarget,
  notes: ObsidianLinkTarget[] = [],
  assets: Record<string, ObsidianAssetTarget> = {}
): ObsidianConversionContext {
  return {
    current,
    findNote: (name) =>
      notes.find((note) => note.title.toLowerCase() === name.trim().toLowerCase()) ?? null,
    findAsset: (name) => assets[name.trim().toLowerCase()] ?? null
  }
}

function convert(markdown: string, ctx: ObsidianConversionContext): ArticleBlock[] {
  return convertPreparedToBlocks(prepareMarkdown(markdown), ctx, 'test-article')
}

function blockText(block: ArticleBlock): string {
  const content = Array.isArray(block.content) ? (block.content as Array<Record<string, unknown>>) : []
  return content
    .map((node) => {
      if (node.type === 'text') return String(node.text ?? '')
      if (node.type === 'link') {
        const inner = node.content as Array<{ text?: string }>
        return inner.map((item) => item.text ?? '').join('')
      }
      return ''
    })
    .join('')
}

test('headings are promoted to H2/H3 consistently', () => {
  const blocks = convert('### Раздел\n\nТекст\n\n#### Подраздел\n', makeContext(targetFor('x', 'X', '')))
  assert.deepEqual(blocks.map((block) => block.type), ['heading', 'paragraph', 'heading'])
  assert.equal(blocks[0].props.level, 2)
  assert.equal(blocks[2].props.level, 3)
})

test('deep headings are capped at H3', () => {
  const blocks = convert('## Раздел\n\n#### Глубокий\n', makeContext(targetFor('x', 'X', '')))
  assert.equal(blocks[0].props.level, 2)
  assert.equal(blocks[1].props.level, 3)
})

test('wiki links resolve to articles and heading anchors', () => {
  const docker = targetFor('obsidian-docker', 'Docker', '### 🚀 Запуск\n')
  const current = targetFor('obsidian-home', 'Домашняя', '')
  const blocks = convert('См. [[Docker#🚀 Запуск]]', makeContext(current, [docker]))
  const link = (blocks[0].content as Array<Record<string, unknown>>).find((node) => node.type === 'link')
  assert.ok(link)
  assert.equal(link.href, `#article-obsidian-docker/${encodeURIComponent('запуск')}`)
  assert.equal(
    (link.content as Array<{ text: string }>)[0].text,
    'Docker: 🚀 Запуск'
  )
})

test('block anchors resolve to the nearest preceding heading', () => {
  const unpack = targetFor(
    'obsidian-raspakovka',
    'Распаковка',
    '### Загрузка образа в Docker\n\n^05fef7\n'
  )
  assert.equal(unpack.blockAnchors.get('05fef7')?.slug, 'загрузка-образа-в-docker')
  const current = targetFor('obsidian-home', 'Домашняя', '')
  const blocks = convert(
    'См. [[Распаковка#^05fef7]]',
    makeContext(current, [unpack])
  )
  const link = (blocks[0].content as Array<Record<string, unknown>>).find((node) => node.type === 'link')
  assert.equal(
    link?.href,
    `#article-obsidian-raspakovka/${encodeURIComponent('загрузка-образа-в-docker')}`
  )
})

test('self block-anchor links use the heading text', () => {
  const note = targetFor('obsidian-lte', 'LTE', '### Проверка\n\n^02be92\n')
  const blocks = convert('См. [[#^02be92]]', makeContext(note))
  const link = (blocks[0].content as Array<Record<string, unknown>>).find((node) => node.type === 'link')
  assert.equal((link?.content as Array<{ text: string }>)[0].text, 'Проверка')
  assert.equal(link?.href, `#article-obsidian-lte/${encodeURIComponent('проверка')}`)
})

test('standalone image embeds become image blocks with width', () => {
  const blocks = convert('![[pic.png|240]]', makeContext(targetFor('x', 'X', ''), [], {
    'pic.png': { url: 'http://localhost:3000/content/uploads/obsidian-a.png', image: true }
  }))
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'image')
  assert.equal(blocks[0].props.width, 240)
  assert.equal(blocks[0].props.url, 'http://localhost:3000/content/uploads/obsidian-a.png')
})

test('image embeds inside table cells become links', () => {
  const asset: ObsidianAssetTarget = {
    url: 'http://localhost:3000/content/uploads/obsidian-a.jpg',
    image: true
  }
  const markdown = '| Термин | Описание |\n|---|---|\n| Мама | ![[mama.jpg\\|245]] |\n'
  const blocks = convert(markdown, makeContext(targetFor('x', 'X', ''), [], { 'mama.jpg': asset }))
  assert.equal(blocks[0].type, 'table')
  const rows = (blocks[0].content as { rows: Array<{ cells: Array<{ content: Array<Record<string, unknown>> }> }> }).rows
  const cell = rows[1].cells[1]
  const link = cell.content.find((node) => node.type === 'link')
  assert.equal(link?.href, asset.url)
  assert.equal((link?.content as Array<{ text: string }>)[0].text, 'mama.jpg')
})

test('nested lists become children of list items', () => {
  const blocks = convert('- Родитель\n  - Ребёнок\n', makeContext(targetFor('x', 'X', '')))
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'bulletListItem')
  assert.equal(blockText(blocks[0]), 'Родитель')
  assert.equal(blocks[0].children.length, 1)
  assert.equal(blocks[0].children[0].type, 'bulletListItem')
  assert.equal(blockText(blocks[0].children[0]), 'Ребёнок')
})

test('blockquotes with warnings become important callouts without a duplicated label', () => {
  const blocks = convert(
    '> ⚠️ **Важно:**  \n> На сервере есть интернет\n',
    makeContext(targetFor('x', 'X', ''))
  )
  assert.equal(blocks[0].type, 'callout')
  assert.equal(blocks[0].props.variant, 'important')
  const text = blockText(blocks[0])
  assert.equal(text, 'На сервере есть интернет')
})

test('tips stay info callouts and keep their label', () => {
  const blocks = convert(
    '> 💡 **Совет:**  \n> Рекомендую настроить VPN\n',
    makeContext(targetFor('x', 'X', ''))
  )
  assert.equal(blocks[0].type, 'callout')
  assert.equal(blocks[0].props.variant, 'info')
  assert.equal(blockText(blocks[0]), 'Совет: Рекомендую настроить VPN')
})

test('fenced blocks keep their language', () => {
  const blocks = convert('```bash\ndocker compose up -d\n```\n', makeContext(targetFor('x', 'X', '')))
  assert.equal(blocks[0].type, 'codeBlock')
  assert.equal(blocks[0].props.language, 'bash')
  assert.equal((blocks[0].content as Array<{ text: string }>)[0].text, 'docker compose up -d')
})

test('bare RouterOS commands are wrapped in a code block', () => {
  const markdown = '/system script add name="X" source={\n    :local a 1\n}\n'
  const blocks = convert(markdown, makeContext(targetFor('x', 'X', '')))
  assert.equal(blocks[0].type, 'codeBlock')
  assert.equal(blocks[0].props.language, 'routeros')
  assert.match((blocks[0].content as Array<{ text: string }>)[0].text, /:local a 1/)
})

test('inline styles and code are preserved in text nodes', () => {
  const blocks = convert('**Жирный** и `код` и *курсив*', makeContext(targetFor('x', 'X', '')))
  const content = blocks[0].content as Array<{ type: string; text: string; styles: Record<string, boolean> }>
  assert.equal(content[0].styles.bold, true)
  assert.equal(content[0].text, 'Жирный')
  assert.ok(content.some((node) => node.styles.code && node.text === 'код'))
  assert.ok(content.some((node) => node.styles.italic && node.text === 'курсив'))
})

test('unknown wiki links degrade to plain text without breaking parsing', () => {
  const blocks = convert('Нет заметки [[Неизвестная]]', makeContext(targetFor('x', 'X', '')))
  assert.equal(blockText(blocks[0]), 'Нет заметки Неизвестная')
})
