/**
 * On-demand Obsidian import service used by the admin panel.
 *
 * Obsidian is an optional source of updates, not the primary content store:
 * the server owns articles and their hierarchy, and this service is only an
 * additional way to read notes/changes from a mounted vault folder.
 */
import { readObsidianVault } from './vault.js'
import { importObsidianPayload, type ObsidianImportReport } from './import.js'

export interface ObsidianServiceOptions {
  draftsDir: string
  contentDir: string
}

export interface ObsidianStatus {
  configured: boolean
  vaultDir: string | null
  running: boolean
  lastRunAt: string | null
  lastError: string | null
  lastReport: ObsidianImportReport | null
}

export function obsidianVaultDir(): string | null {
  const value = process.env.OBSIDIAN_VAULT_DIR?.trim()
  return value ? value : null
}

export function defaultPublicBaseUrl(): string {
  const explicit = process.env.NVI_HUB_PUBLIC_URL?.trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  return `http://localhost:${process.env.PORT ?? 3000}`
}

export function createObsidianService(options: ObsidianServiceOptions): {
  status(): ObsidianStatus
  sync(args?: { force?: boolean; publicBaseUrl?: string }): Promise<ObsidianImportReport>
} {
  let lastRunAt: string | null = null
  let lastError: string | null = null
  let lastReport: ObsidianImportReport | null = null
  let pending = 0
  let queue: Promise<unknown> = Promise.resolve()

  const run = async (args: { force?: boolean; publicBaseUrl?: string }): Promise<ObsidianImportReport> => {
    const vaultDir = obsidianVaultDir()
    if (!vaultDir) {
      throw new Error(
        'Папка Obsidian не настроена: задайте OBSIDIAN_VAULT_DIR и смонтируйте её в контейнер'
      )
    }
    try {
      const payload = readObsidianVault(vaultDir)
      const report = importObsidianPayload(
        { ...payload, force: args.force },
        {
          draftsDir: options.draftsDir,
          contentDir: options.contentDir,
          publicBaseUrl: args.publicBaseUrl ?? defaultPublicBaseUrl(),
          force: args.force
        }
      )
      lastReport = report
      lastRunAt = new Date().toISOString()
      lastError = report.ok
        ? null
        : report.errors.map((item) => `${item.note}: ${item.message}`).join('; ')
      return report
    } catch (error) {
      lastRunAt = new Date().toISOString()
      lastError = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  return {
    status(): ObsidianStatus {
      const vaultDir = obsidianVaultDir()
      return {
        configured: !!vaultDir,
        vaultDir,
        running: pending > 0,
        lastRunAt,
        lastError,
        lastReport
      }
    },
    async sync(args = {}): Promise<ObsidianImportReport> {
      pending += 1
      const task = queue.then(() => run(args))
      queue = task.then(
        () => undefined,
        () => undefined
      )
      try {
        return await task
      } finally {
        pending -= 1
      }
    }
  }
}
