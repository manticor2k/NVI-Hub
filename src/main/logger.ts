/**
 * Rotating file logger under userData and process-level error handlers.
 */
import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs'
import { join } from 'path'

const MAX_LOG_BYTES = 2 * 1024 * 1024
/**
 * Console writes go to the pipes inherited from whoever started the app. If the
 * parent closes those pipes, every further write raises EPIPE. Never mirror to
 * the console again after that: the previous code retried console.error from
 * the uncaughtException handler, which produced an endless EPIPE loop, pegged
 * the main process and blocked the UI.
 */
let consoleUsable = true
let handlingProcessError = false

function disableConsoleOnPipeError(): void {
  const disable = (): void => {
    consoleUsable = false
  }
  process.stdout.on('error', disable)
  process.stderr.on('error', disable)
}

disableConsoleOnPipeError()

function logsDir(): string {
  return join(app.getPath('userData'), 'logs')
}

function logFilePath(): string {
  return join(logsDir(), 'main.log')
}

function ensureLogDir(): void {
  const dir = logsDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function rotateIfNeeded(): void {
  const path = logFilePath()
  if (!existsSync(path)) return
  try {
    if (statSync(path).size < MAX_LOG_BYTES) return
    const rotated = join(logsDir(), 'main.prev.log')
    // rename over an existing read-only/locked previous log fails on Windows,
    // leaving the current log growing without bound.
    rmSync(rotated, { force: true })
    renameSync(path, rotated)
  } catch {
    // ignore rotate failures
  }
}

function write(level: string, message: string, err?: unknown): void {
  const stamp = new Date().toISOString()
  let line = `[${stamp}] [${level}] ${message}`
  if (err !== undefined) {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    line += `\n${detail}`
  }
  line += '\n'

  try {
    ensureLogDir()
    rotateIfNeeded()
    appendFileSync(logFilePath(), line, 'utf-8')
  } catch {
    // logging must never crash the app
  }

  if (!consoleUsable) return
  try {
    if (level === 'error') {
      console.error(message, err ?? '')
    } else if (level === 'warn') {
      console.warn(message, err ?? '')
    } else {
      console.log(message)
    }
  } catch {
    consoleUsable = false
  }
}

export const logger = {
  info(message: string): void {
    write('info', message)
  },
  warn(message: string, err?: unknown): void {
    write('warn', message, err)
  },
  error(message: string, err?: unknown): void {
    write('error', message, err)
  }
}

export function setupProcessErrorHandlers(): void {
  const handle = (label: string, error: unknown): void => {
    if (handlingProcessError) return
    handlingProcessError = true
    try {
      logger.error(label, error)
    } finally {
      handlingProcessError = false
    }
  }
  process.on('uncaughtException', (err) => handle('uncaughtException', err))
  process.on('unhandledRejection', (reason) => handle('unhandledRejection', reason))
}
