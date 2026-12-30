/**
 * OS-encrypted vault for monitoring server passwords.
 *
 * The renderer can read/write the vault only through typed IPC. The vault file
 * contains a single safeStorage-encrypted blob; plaintext passwords are never
 * written to disk by NVI Hub.
 */
import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type {
  MonitoringSecrets,
  MonitoringSecretsReplaceResult,
  MonitoringSecretsResult
} from '../shared/api'
import { logger } from './logger'
import { normalizeMonitoringSecrets } from './monitoringSecretSchema'

const VAULT_FILE = 'monitoring-secrets.bin'
const VAULT_VERSION = 1

let cachedSecrets: MonitoringSecrets | null = null

function vaultPath(): string {
  return join(app.getPath('userData'), VAULT_FILE)
}

function encryptionError(): string {
  if (
    process.platform === 'linux' &&
    typeof safeStorage.getSelectedStorageBackend === 'function' &&
    safeStorage.getSelectedStorageBackend() === 'basic_text'
  ) {
    return 'На Linux не настроена связка ключей (libsecret/KWallet): системное шифрование паролей недоступно.'
  }
  return 'Системное шифрование паролей недоступно. Войдите в систему и перезапустите NVI Hub.'
}

function requireEncryption(): void {
  if (typeof safeStorage.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) {
    throw new Error(encryptionError())
  }
}

function readSecrets(): MonitoringSecrets {
  if (cachedSecrets) return { ...cachedSecrets }
  requireEncryption()

  const path = vaultPath()
  if (!existsSync(path)) {
    cachedSecrets = {}
    return {}
  }

  let plaintext: string
  try {
    plaintext = safeStorage.decryptString(readFileSync(path))
  } catch {
    throw new Error('Не удалось расшифровать хранилище паролей. Файл мог быть повреждён или создан другим пользователем Windows.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch {
    throw new Error('Хранилище паролей повреждено: ожидался зашифрованный JSON.')
  }

  const record = parsed as { version?: unknown; secrets?: unknown } | null
  if (!record || record.version !== VAULT_VERSION) {
    throw new Error('Хранилище паролей имеет неподдерживаемый формат.')
  }

  const secrets = normalizeMonitoringSecrets(record.secrets)
  if (!secrets) {
    throw new Error('Хранилище паролей содержит некорректные записи.')
  }

  cachedSecrets = secrets
  return { ...secrets }
}

function writeSecrets(secrets: MonitoringSecrets): void {
  requireEncryption()
  const payload = JSON.stringify({ version: VAULT_VERSION, secrets })
  const encrypted = safeStorage.encryptString(payload)
  const path = vaultPath()
  const tempPath = `${path}.${process.pid}.tmp`

  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tempPath, encrypted, { mode: 0o600 })
    renameSync(tempPath, path)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      // temp file may not exist
    }
    throw error
  }
  cachedSecrets = secrets
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Ошибка защищённого хранилища паролей.'
}

export function setupMonitoringSecrets(): void {
  ipcMain.handle('monitoring:secrets-read', (): MonitoringSecretsResult => {
    try {
      return { ok: true, secrets: readSecrets() }
    } catch (error) {
      logger.error('Monitoring secrets read failed', error)
      return { ok: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('monitoring:secrets-replace', (_, raw: unknown): MonitoringSecretsReplaceResult => {
    try {
      const secrets = normalizeMonitoringSecrets(raw)
      if (!secrets) {
        return { ok: false, error: 'Некорректный формат данных для хранилища паролей.' }
      }
      writeSecrets(secrets)
      return { ok: true }
    } catch (error) {
      logger.error('Monitoring secrets write failed', error)
      return { ok: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('monitoring:secrets-reset', (): MonitoringSecretsReplaceResult => {
    try {
      const path = vaultPath()
      if (existsSync(path)) unlinkSync(path)
      cachedSecrets = {}
      return { ok: true }
    } catch (error) {
      logger.error('Monitoring secrets reset failed', error)
      return { ok: false, error: errorMessage(error) }
    }
  })
}
