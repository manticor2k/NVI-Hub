import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  importObsidianPayload,
  type ObsidianDraft,
  type ObsidianImportReport
} from './import.js'

const PNG_DATA_URL =
  'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64')
const DOCX_DATA_URL =
  'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' +
  Buffer.from('fake docx payload').toString('base64')

interface Fixture {
  root: string
  draftsDir: string
  contentDir: string
}

function setup(manifest?: unknown): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'nvi-obsidian-'))
  const draftsDir = join(root, 'drafts')
  const contentDir = join(root, 'content')
  writeManifest(root, {
    version: 3,
    sections: [
      {
        id: 'instructions',
        title: 'Инструкции',
        icon: 'book',
        subsections: [
          { id: 'mikrotik', title: 'MikroTik', items: [] },
          { id: 'server', title: 'Сервер', items: [] }
        ]
      }
    ]
  })
  if (manifest) writeManifest(root, manifest)
  return { root, draftsDir, contentDir }
}

function writeManifest(root: string, manifest: unknown): void {
  const dir = join(root, 'content')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
}

function deleteFixture(fixture: Fixture): void {
  rmSync(fixture.root, { recursive: true, force: true })
}

function run(
  fixture: Fixture,
  files: Array<{ path: string; content: string }>,
  assets: Array<{ path: string; dataUrl: string }> = [],
  force = false
): ObsidianImportReport {
  return importObsidianPayload(
    { files, assets, force },
    {
      draftsDir: fixture.draftsDir,
      contentDir: fixture.contentDir,
      publicBaseUrl: 'http://localhost:3000',
      force
    }
  )
}

function manifestOf(fixture: Fixture): {
  version: number
  sections: Array<{
    id: string
    title: string
    subsections?: Array<{ id: string; title: string; items: Array<{ id: string; title: string; version: number; htmlFile?: string }> }>
  }>
} {
  return JSON.parse(readFileSync(join(fixture.contentDir, 'manifest.json'), 'utf8'))
}

function allItems(fixture: Fixture): Array<{ id: string; title: string; version: number; htmlFile?: string }> {
  const manifest = manifestOf(fixture)
  return manifest.sections.flatMap((section) =>
    (section.subsections ?? []).flatMap((sub) => sub.items)
  )
}

function draftOf(fixture: Fixture, id: string): ObsidianDraft {
  return JSON.parse(readFileSync(join(fixture.draftsDir, `${id}.json`), 'utf8')) as ObsidianDraft
}

function writeDraft(fixture: Fixture, draft: ObsidianDraft): void {
  writeFileSync(join(fixture.draftsDir, `${draft.id}.json`), JSON.stringify(draft, null, 2), 'utf8')
}

function replaceParagraphText(draft: ObsidianDraft, text: string): void {
  const paragraph = draft.blocks.find((block) => block.type === 'paragraph' && Array.isArray(block.content))
  assert.ok(paragraph, 'draft must contain a paragraph')
  const content = paragraph.content as Array<{ type: string; text: string }>
  const textNode = content.find((node) => node.type === 'text' && node.text.trim())
  assert.ok(textNode, 'paragraph must contain text')
  textNode.text = text
  draft.updatedAt = new Date().toISOString()
}

function draftText(draft: ObsidianDraft): string {
  return draft.blocks
    .flatMap((block) => (Array.isArray(block.content) ? (block.content as Array<{ text?: string }>) : []))
    .map((node) => node.text ?? '')
    .join(' ')
}

test('imports notes as published drafts in the planned hierarchy', () => {
  const fixture = setup()
  try {
    const dockerMarkdown = [
      '## Запуск',
      '',
      'См. [[VPN]] и ![[pic.png|240]]',
      '',
      '![[pic.png|240]]',
      '',
      '![[file.docx]]',
      '',
      '- Родитель',
      '  - Ребёнок',
      ''
    ].join('\n')
    const report = run(
      fixture,
      [
        { path: 'Docker.md', content: dockerMarkdown },
        { path: 'VPN.md', content: '## Установка\n\nТекст\n' }
      ],
      [
        { path: '_resoure/pic.png', dataUrl: PNG_DATA_URL },
        { path: '_resoure/file.docx', dataUrl: DOCX_DATA_URL }
      ]
    )

    assert.equal(report.ok, true)
    assert.equal(report.created, 2)
    assert.equal(report.errors.length, 0)

    const manifest = manifestOf(fixture)
    const section = manifest.sections.find((item) => item.id === 'instructions')
    assert.ok(section)
    assert.deepEqual(
      section.subsections?.map((sub) => sub.id),
      ['getting-started', 'mikrotik', 'server', 'montazh', 'kamery', 'rupory']
    )
    assert.equal(section.subsections?.[0].title, 'Начало работы')
    assert.equal(manifest.sections[0].subsections?.[2].title, 'Сервер и гард')
    const vpnItem = allItems(fixture).find((item) => item.title === 'VPN: установка и подключение')
    const dockerItem = allItems(fixture).find((item) => item.title === 'Docker: запуск и остановка гарда')
    assert.ok(vpnItem)
    assert.ok(dockerItem)
    assert.ok(section.subsections?.[0].items.some((item) => item.id === vpnItem.id))
    assert.ok(section.subsections?.[2].items.some((item) => item.id === dockerItem.id))

    const dockerDraft = draftOf(fixture, dockerItem.id)
    assert.equal(dockerDraft.published, true)
    assert.equal(dockerDraft.source?.kind, 'obsidian')
    assert.equal(dockerDraft.sectionId, 'instructions')
    assert.equal(dockerDraft.subsectionId, 'server')
    assert.ok(dockerDraft.publishedSnapshot)

    const html = readFileSync(join(fixture.contentDir, dockerDraft.htmlFile), 'utf8')
    assert.match(html, /src="data:image\/png;base64,/)
    assert.match(html, /href="data:application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document;base64,/)
    assert.match(html, new RegExp(`href="#article-${vpnItem.id}"`))
    assert.match(html, /<li>Родитель<ul class="article-task-list"><li>Ребёнок<\/li><\/ul><\/li>/)

    // The uploaded image is stored on disk for republishing, while published
    // HTML embeds it as a data: URL for offline use.
    assert.ok(
      readdirSync(join(fixture.contentDir, 'uploads')).some(
        (name) => name.startsWith('obsidian-') && name.endsWith('.png')
      )
    )
    assert.ok(dockerDraft.blocks.some((block) => block.type === 'image'))

    // Repeating the same import must be a no-op.
    const versionBefore = manifestOf(fixture).version
    const second = run(fixture, [
      { path: 'Docker.md', content: dockerMarkdown },
      { path: 'VPN.md', content: '## Установка\n\nТекст\n' }
    ])
    assert.equal(second.created, 0)
    assert.equal(second.updated, 0)
    assert.equal(second.unchanged, 2)
    assert.equal(manifestOf(fixture).version, versionBefore)
  } finally {
    deleteFixture(fixture)
  }
})

test('admin edits are not overwritten until forced', () => {
  const fixture = setup()
  try {
    const first = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 1\n' }])
    const id = first.articles[0].id
    const draft = draftOf(fixture, id)
    replaceParagraphText(draft, 'Версия 1 (правка в админке)')
    writeDraft(fixture, draft)

    // Vault unchanged + admin edit → nothing to do, no conflict noise.
    const unchanged = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 1\n' }])
    assert.equal(unchanged.unchanged, 1)
    assert.equal(unchanged.conflicts.length, 0)
    assert.match(draftText(draftOf(fixture, id)), /правка в админке/)

    // Vault changed + admin edit → conflict, admin version kept.
    const conflict = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 2\n' }])
    assert.equal(conflict.conflicts.length, 1)
    assert.equal(conflict.updated, 0)
    assert.match(draftText(draftOf(fixture, id)), /правка в админке/)
    assert.equal(allItems(fixture).find((item) => item.id === id)?.version, 1)

    // Force deliberately replaces the server version and bumps the item version.
    const forced = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 2\n' }], [], true)
    assert.equal(forced.updated, 1)
    const updatedDraft = draftOf(fixture, id)
    assert.match(draftText(updatedDraft), /Версия 2/)
    assert.equal(updatedDraft.published, true)
    assert.equal(allItems(fixture).find((item) => item.id === id)?.version, 2)
    const html = readFileSync(join(fixture.contentDir, updatedDraft.htmlFile), 'utf8')
    assert.match(html, /Версия 2/)
  } finally {
    deleteFixture(fixture)
  }
})

test('hierarchy chosen in admin is preserved when the note updates', () => {
  const fixture = setup()
  try {
    const first = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 1\n' }])
    const id = first.articles[0].id
    const draft = draftOf(fixture, id)
    draft.subsectionId = 'mikrotik'
    draft.subsectionTitle = 'MikroTik'
    writeDraft(fixture, draft)

    const manifest = manifestOf(fixture)
    const section = manifest.sections.find((item) => item.id === 'instructions')
    const serverSub = section?.subsections?.find((sub) => sub.id === 'server')
    const mikrotikSub = section?.subsections?.find((sub) => sub.id === 'mikrotik')
    assert.ok(serverSub && mikrotikSub)
    const item = serverSub.items.find((entry) => entry.id === id)
    assert.ok(item)
    serverSub.items = serverSub.items.filter((entry) => entry.id !== id)
    mikrotikSub.items.push(item)
    writeManifest(fixture.root, manifest)

    const updated = run(fixture, [{ path: 'Docker.md', content: '## Запуск\n\nВерсия 2\n' }])
    assert.equal(updated.updated, 1)
    const after = draftOf(fixture, id)
    assert.equal(after.subsectionId, 'mikrotik')
    const manifestAfter = manifestOf(fixture)
    const sectionAfter = manifestAfter.sections.find((item2) => item2.id === 'instructions')
    assert.ok(sectionAfter?.subsections?.find((sub) => sub.id === 'mikrotik')?.items.some((entry) => entry.id === id))
    assert.equal(
      sectionAfter?.subsections?.find((sub) => sub.id === 'server')?.items.some((entry) => entry.id === id),
      false
    )
  } finally {
    deleteFixture(fixture)
  }
})

test('removed notes delete their articles unless edited in admin', () => {
  const fixture = setup()
  try {
    run(fixture, [
      { path: 'Docker.md', content: '## Запуск\n\nТекст\n' },
      { path: 'VPN.md', content: '## VPN\n\nТекст\n' }
    ])
    const dockerItem = allItems(fixture).find((item) => item.title.startsWith('Docker'))
    assert.ok(dockerItem)
    const htmlFile = dockerItem.htmlFile ?? ''
    const removed = run(fixture, [{ path: 'VPN.md', content: '## VPN\n\nТекст\n' }])
    assert.equal(removed.removed, 1)
    assert.equal(existsSync(join(fixture.draftsDir, `${dockerItem.id}.json`)), false)
    assert.equal(existsSync(join(fixture.contentDir, htmlFile)), false)
    assert.equal(allItems(fixture).some((item) => item.id === dockerItem.id), false)
  } finally {
    deleteFixture(fixture)
  }
})

test('an edited article is kept when its note is deleted', () => {
  const fixture = setup()
  try {
    run(fixture, [
      { path: 'Docker.md', content: '## Запуск\n\nТекст\n' },
      { path: 'VPN.md', content: '## VPN\n\nТекст\n' }
    ])
    const dockerItem = allItems(fixture).find((item) => item.title.startsWith('Docker'))
    assert.ok(dockerItem)
    const draft = draftOf(fixture, dockerItem.id)
    replaceParagraphText(draft, 'Текст (правка)')
    writeDraft(fixture, draft)

    const removed = run(fixture, [{ path: 'VPN.md', content: '## VPN\n\nТекст\n' }])
    assert.equal(removed.removed, 0)
    assert.equal(removed.conflicts.length, 1)
    assert.ok(allItems(fixture).some((item) => item.id === dockerItem.id))
    assert.equal(existsSync(join(fixture.draftsDir, `${dockerItem.id}.json`)), true)
  } finally {
    deleteFixture(fixture)
  }
})

test('a note covered by an existing article is not duplicated and links resolve', () => {
  const fixture = setup({
    version: 7,
    sections: [
      {
        id: 'instructions',
        title: 'Инструкции',
        icon: 'book',
        subsections: [
          {
            id: 'rupory',
            title: 'Рупоры',
            items: [
              {
                id: 'article-repka',
                title: 'RepkaPI',
                type: 'article',
                htmlFile: 'repkapi.html',
                version: 1
              }
            ]
          }
        ]
      }
    ]
  })
  try {
    const report = run(fixture, [
      { path: 'RepkaPI.md', content: '## Настройка\n\nКраткая версия\n' },
      { path: 'Home.md', content: 'См. [[RepkaPI]]\n' }
    ])
    assert.deepEqual(report.ignored, ['RepkaPI'])
    assert.equal(report.created, 1)
    const items = allItems(fixture)
    assert.equal(items.filter((item) => item.title === 'RepkaPI').length, 1)
    const home = items.find((item) => item.title === 'Home')
    assert.ok(home)
    const homeDraft = draftOf(fixture, home.id)
    assert.equal(homeDraft.subsectionId, 'other')
    const html = readFileSync(join(fixture.contentDir, homeDraft.htmlFile), 'utf8')
    assert.match(html, /href="#article-article-repka"/)
  } finally {
    deleteFixture(fixture)
  }
})
