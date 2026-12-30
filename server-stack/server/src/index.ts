import express from 'express'
import cors from 'cors'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { mkdirSync } from 'fs'
import { basePath, withBase } from './base-path.js'
import { createApiRouter } from './routes/api.js'
import { createAuthRouter } from './routes/auth.js'
import { initAuth, isAuthConfigured } from './auth.js'
import {
  ensureDraftsForPublishedArticles,
  ensurePublishedSnapshotsFromHtml
} from './publishedDrafts.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

// DATA_DIR is configurable via env var (Docker volume mount)
// Default: server-stack/data/ (relative to this file's location)
const DATA_DIR = process.env.DATA_DIR ?? join(__dirname, '..', '..', 'data')
const DRAFTS_DIR = join(DATA_DIR, 'drafts')
const CONTENT_DIR = join(DATA_DIR, 'content')
const RELEASES_DIR = join(DATA_DIR, 'releases')

mkdirSync(DRAFTS_DIR, { recursive: true })
mkdirSync(CONTENT_DIR, { recursive: true })
mkdirSync(RELEASES_DIR, { recursive: true })
initAuth(DATA_DIR)

// Published HTML from older data may have no draft records; create them once
// so every article can be edited, moved and republished from the admin panel.
const draftReport = ensureDraftsForPublishedArticles(CONTENT_DIR, DRAFTS_DIR)
if (draftReport.created > 0) {
  console.log(`Editable drafts created from published HTML: ${draftReport.created}`)
}
for (const failure of draftReport.failed) {
  console.warn(`Draft conversion failed for ${failure.id} (${failure.title}): ${failure.error}`)
}

// Older saves dropped the snapshot of the last published version, which made
// "discard changes" fail. Rebuild missing snapshots from the published HTML.
const snapshotReport = ensurePublishedSnapshotsFromHtml(CONTENT_DIR, DRAFTS_DIR)
if (snapshotReport.repaired > 0) {
  console.log(`Published-version snapshots restored: ${snapshotReport.repaired}`)
}
for (const failure of snapshotReport.failed) {
  console.warn(`Snapshot restore failed for ${failure.id}: ${failure.error}`)
}

const PORT = Number(process.env.PORT ?? 3000)
// Docker/nginx needs 0.0.0.0; a standalone local server should set HOST=127.0.0.1.
const HOST = process.env.HOST?.trim() || '0.0.0.0'
const PREFIX = basePath()

const app = express()

app.use(cors())
app.use(express.json({ limit: '50mb' }))

const routes = express.Router()

// Static: published content → GET {prefix}/content/*
routes.use('/content', express.static(CONTENT_DIR))

// Static: app releases → GET {prefix}/releases/*
routes.use('/releases', express.static(RELEASES_DIR))

// Admin SPA — served by nginx in production; served here for dev convenience
const adminDist = join(__dirname, '..', '..', 'admin', 'dist')
routes.use('/admin', express.static(adminDist))
routes.get('/admin/*', (_req, res) => {
  res.sendFile(join(adminDist, 'index.html'))
})

// API
routes.use('/api/auth', createAuthRouter())
routes.use('/api', createApiRouter(DRAFTS_DIR, CONTENT_DIR))

routes.get('/health', (_req, res) => {
  res.type('text/plain').send('ok')
})

if (PREFIX) app.use(PREFIX, routes)
else app.use(routes)

app.listen(PORT, HOST, () => {
  const root = PREFIX || ''
  const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST
  const base = `http://${displayHost}:${PORT}`
  console.log(`NVI Hub server running on ${base} (bind ${HOST})`)
  console.log(`  Admin panel: ${base}${withBase('/admin')}`)
  console.log(`  Content:     ${base}${withBase('/content/manifest.json')}`)
  if (!isAuthConfigured()) {
    console.warn('  WARNING: ADMIN_PASSWORD is not set — API is unprotected!')
  }
})
