/**
 * Information architecture for the Obsidian knowledge base inside NVI Hub.
 *
 * The application already has one article section ("Инструкции") with
 * device-focused subsections. Instead of creating a second, overlapping
 * catalogue, imported notes are placed into that existing section following
 * the usual knowledge-base canon:
 *
 *   - one place for every instruction;
 *   - groups ordered by the engineer's workflow (start → devices → server →
 *     mounting → peripherals);
 *   - short, action-oriented titles (what the article is about);
 *   - existing articles stay where they are, the more detailed existing
 *     RepkaPI article is not duplicated by the shorter Obsidian note.
 *
 * These values are only used for the initial import and for *new* notes.
 * Later renames, moves and ordering done in the admin panel are preserved.
 */

export interface ObsidianSubsectionDefinition {
  id: string
  title: string
}

export interface ObsidianNoteRule {
  /** Obsidian note name (file name without `.md`). */
  note: string
  subsectionId: string
  title: string
}

export interface ObsidianDuplicateRule {
  note: string
  /** Existing manifest article title that already covers this note. */
  existingTitle: string
  /** Fallback placement if the existing article cannot be found. */
  subsectionId: string
  title: string
}

export const OBSIDIAN_SECTION = {
  id: 'instructions',
  title: 'Инструкции',
  icon: 'book'
} as const

/** Order of subsections for the initial import. */
export const OBSIDIAN_SUBSECTIONS: ObsidianSubsectionDefinition[] = [
  { id: 'getting-started', title: 'Начало работы' },
  { id: 'mikrotik', title: 'MikroTik' },
  { id: 'server', title: 'Сервер и гард' },
  { id: 'montazh', title: 'Монтаж и оборудование' },
  { id: 'kamery', title: 'Камеры' },
  { id: 'rupory', title: 'Рупоры' }
]

/** Order of imported notes inside their subsections. */
export const OBSIDIAN_NOTE_RULES: ObsidianNoteRule[] = [
  { note: 'VPN', subsectionId: 'getting-started', title: 'VPN: установка и подключение' },
  {
    note: 'По работе инженером',
    subsectionId: 'getting-started',
    title: 'Ежедневные отчёты и журналы'
  },
  {
    note: 'Модели и образы',
    subsectionId: 'getting-started',
    title: 'Модели, образы и конфигурации'
  },
  {
    note: 'Распаковка',
    subsectionId: 'getting-started',
    title: 'Распаковка конфигураций, моделей и образов'
  },
  {
    note: 'Первоначальная настройка MikroTik LTE',
    subsectionId: 'mikrotik',
    title: 'Первоначальная настройка MikroTik LTE'
  },
  {
    note: 'lte1',
    subsectionId: 'mikrotik',
    title: 'LTE: качество сигнала и контроль связи'
  },
  {
    note: 'Настройка сети',
    subsectionId: 'server',
    title: 'Настройка сети сервера'
  },
  { note: 'Docker', subsectionId: 'server', title: 'Docker: запуск и остановка гарда' },
  { note: 'Docker ошибки', subsectionId: 'server', title: 'Docker: диагностика ошибок' },
  { note: 'ГТИ', subsectionId: 'server', title: 'ГТИ: подключение телеметрии' },
  {
    note: 'Сборка и монтаж оборудования в климатическом шкафу',
    subsectionId: 'montazh',
    title: 'Сборка и монтаж оборудования в климатическом шкафу'
  },
  { note: 'Камеры', subsectionId: 'kamery', title: 'Настройка камер' }
]

/**
 * Notes that are intentionally not imported: the application already contains
 * a more detailed published article on the same topic. Links to the note are
 * resolved to that article.
 */
export const OBSIDIAN_DUPLICATE_RULES: ObsidianDuplicateRule[] = [
  {
    note: 'RepkaPI',
    existingTitle: 'RepkaPI',
    subsectionId: 'rupory',
    title: 'RepkaPI'
  }
]

/** Subsection for notes that have no rule yet; never loses incoming notes. */
export const OBSIDIAN_FALLBACK_SUBSECTION: ObsidianSubsectionDefinition = {
  id: 'other',
  title: 'Прочее'
}

function normalize(name: string): string {
  return name.trim().toLowerCase()
}

export function findNoteRule(noteName: string): ObsidianNoteRule | undefined {
  const key = normalize(noteName)
  return OBSIDIAN_NOTE_RULES.find((rule) => normalize(rule.note) === key)
}

export function findDuplicateRule(noteName: string): ObsidianDuplicateRule | undefined {
  const key = normalize(noteName)
  return OBSIDIAN_DUPLICATE_RULES.find((rule) => normalize(rule.note) === key)
}

export function noteRuleIndex(noteName: string): number {
  const key = normalize(noteName)
  const index = OBSIDIAN_NOTE_RULES.findIndex((rule) => normalize(rule.note) === key)
  return index < 0 ? OBSIDIAN_NOTE_RULES.length + 1 : index
}

export function subsectionTitle(subsectionId: string): string | undefined {
  return (
    OBSIDIAN_SUBSECTIONS.find((sub) => sub.id === subsectionId)?.title ??
    (subsectionId === OBSIDIAN_FALLBACK_SUBSECTION.id
      ? OBSIDIAN_FALLBACK_SUBSECTION.title
      : undefined)
  )
}
