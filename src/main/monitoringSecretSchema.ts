/**
 * Pure validation for the monitoring password vault. Kept free of Electron
 * imports so the rules can be unit-tested without a running app.
 */
import type { MonitoringSecrets } from '../shared/api'

export const MONITORING_SECRETS_MAX_OBJECTS = 2048
export const MONITORING_SECRETS_MAX_PASSWORD_LENGTH = 4096
export const MONITORING_OBJECT_ID_RE = /^owl\d{4}\/$/

/** Validate renderer input and drop empty entries (they remove a stored password). */
export function normalizeMonitoringSecrets(value: unknown): MonitoringSecrets | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > MONITORING_SECRETS_MAX_OBJECTS) return null

  const secrets: MonitoringSecrets = {}
  for (const [id, password] of entries) {
    if (!MONITORING_OBJECT_ID_RE.test(id)) return null
    if (typeof password !== 'string' || password.length > MONITORING_SECRETS_MAX_PASSWORD_LENGTH) return null
    if (password) secrets[id] = password
  }
  return secrets
}
