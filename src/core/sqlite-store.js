import fs from 'node:fs'
import path from 'node:path'
import { openDatabase, execWithRetry, isBusyError, sleepSync } from './sqlite-open.js'
import { normalizeRecord, tokenize, TIER_RANK, TIERS } from './store.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  layer TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  text_key TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  entities TEXT NOT NULL DEFAULT '[]',
  confidence REAL,
  source TEXT,
  verified INTEGER,
  tier TEXT NOT NULL,
  evidence_refs TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (namespace, id),
  UNIQUE (namespace, text_key)
);
CREATE INDEX IF NOT EXISTS idx_memories_ns_tier ON memories(namespace, tier);
`

function rowToRecord(row) {
  return {
    v: 2,
    id: row.id,
    layer: row.layer,
    kind: row.kind,
    text: row.text,
    tags: JSON.parse(row.tags || '[]'),
    entities: JSON.parse(row.entities || '[]'),
    confidence: row.confidence ?? undefined,
    source: row.source ?? undefined,
    verified: row.verified === null ? undefined : row.verified === 1,
    tier: row.tier,
    evidenceRefs: JSON.parse(row.evidence_refs || '[]'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class SqliteStore {
  constructor(file, options = {}) {
    this.namespace = String(options.namespace ?? 'default')
    this.file = file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = openDatabase(file)
    execWithRetry(this.db, SCHEMA)
  }

  close() { this.db.close() }

  save(input) {
    const record = normalizeRecord(input)
    if (record === undefined) throw new Error('text is required')
    const key = record.text.replace(/\s+/g, ' ')
    let lastError
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const existing = this.db.prepare('SELECT * FROM memories WHERE namespace = ? AND text_key = ?').get(this.namespace, key)
      if (existing !== undefined) return { duplicate: true, record: rowToRecord(existing) }
      try {
        this.db.prepare(`INSERT INTO memories (id, namespace, layer, kind, text, text_key, tags, entities, confidence, source, verified, tier, evidence_refs, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          record.id, this.namespace, record.layer, record.kind, record.text, key,
          JSON.stringify(record.tags), JSON.stringify(record.entities),
          record.confidence ?? null, record.source ?? null,
          record.verified === undefined ? null : record.verified ? 1 : 0,
          record.tier, JSON.stringify(record.evidenceRefs), record.createdAt, record.updatedAt,
        )
        return { duplicate: false, record }
      } catch (error) {
        lastError = error
        if (String(error?.message ?? '').includes('UNIQUE')) {
          const again = this.db.prepare('SELECT * FROM memories WHERE namespace = ? AND text_key = ?').get(this.namespace, key)
          if (again !== undefined) return { duplicate: true, record: rowToRecord(again) }
          throw error
        }
        if (!isBusyError(error)) throw error
        sleepSync(Math.min(150, 15 + attempt * 5))
      }
    }
    throw lastError
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM memories WHERE namespace = ? AND id = ?').get(this.namespace, id)
    return row === undefined ? undefined : rowToRecord(row)
  }

  forget(id) {
    const result = this.db.prepare('DELETE FROM memories WHERE namespace = ? AND id = ?').run(this.namespace, id)
    return Number(result.changes) > 0
  }

  update(id, patch = {}) {
    const record = this.get(id)
    if (record === undefined) return undefined
    const text = typeof patch.text === 'string' && patch.text.trim() !== '' ? patch.text.trim() : record.text
    const key = text.replace(/\s+/g, ' ')
    const tags = Array.isArray(patch.tags) ? patch.tags : record.tags
    const entities = Array.isArray(patch.entities) ? patch.entities : record.entities
    const confidence = patch.confidence !== undefined ? patch.confidence : record.confidence
    const source = patch.source !== undefined ? patch.source : record.source
    const tier = patch.tier !== undefined ? patch.tier : record.tier
    const evidenceRefs = Array.isArray(patch.evidenceRefs) ? patch.evidenceRefs : record.evidenceRefs
    try {
      this.db.prepare('UPDATE memories SET text = ?, text_key = ?, tags = ?, entities = ?, confidence = ?, source = ?, tier = ?, evidence_refs = ?, updated_at = ? WHERE namespace = ? AND id = ?')
        .run(text, key, JSON.stringify(tags), JSON.stringify(entities), confidence ?? null, source ?? null, tier, JSON.stringify(evidenceRefs), Date.now(), this.namespace, id)
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) throw new Error('duplicate memory text')
      throw error
    }
    return this.get(id)
  }

  verify(id, evidenceRefs) {
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) throw new Error('evidenceRefs required')
    const record = this.get(id)
    if (record === undefined) return undefined
    this.db.prepare('UPDATE memories SET tier = ?, verified = 1, evidence_refs = ?, updated_at = ? WHERE namespace = ? AND id = ?')
      .run('verified', JSON.stringify(evidenceRefs.slice(0, 8)), Date.now(), this.namespace, id)
    return this.get(id)
  }

  search(query, options = {}) {
    const minTier = TIERS.includes(options.minTier) ? options.minTier : 'verified'
    const minRank = options.includeCandidates ? 0 : TIER_RANK[minTier]
    const limit = Math.min(50, Math.max(1, options.limit ?? 10))
    const rows = this.db.prepare('SELECT * FROM memories WHERE namespace = ?').all(this.namespace)
    const q = tokenize(query)
    const scored = []
    for (const row of rows) {
      const record = rowToRecord(row)
      if (TIER_RANK[record.tier] < minRank) continue
      if (q.size === 0) { scored.push({ record, score: 0 }); continue }
      const tokens = tokenize(record.text + ' ' + record.tags.join(' ') + ' ' + record.entities.join(' '))
      let matched = 0
      for (const token of q) if (tokens.has(token)) matched += 1
      if (matched === 0) continue
      scored.push({ record, score: matched / q.size + (TIER_RANK[record.tier] - 1) * 0.05 + (record.confidence ?? 0.5) * 0.05 })
    }
    scored.sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt)
    return scored.slice(0, limit)
  }

  list(options = {}) {
    let rows = this.db.prepare('SELECT * FROM memories WHERE namespace = ?').all(this.namespace).map(rowToRecord)
    if (options.tier) rows = rows.filter((r) => r.tier === options.tier)
    if (options.kind) rows = rows.filter((r) => r.kind === options.kind)
    rows.sort((a, b) => b.updatedAt - a.updatedAt)
    return rows.slice(0, Math.min(2000, options.limit ?? 50))
  }

  stats() {
    const rows = this.db.prepare('SELECT tier, kind, COUNT(*) AS n FROM memories WHERE namespace = ? GROUP BY tier, kind').all(this.namespace)
    const byTier = {}
    const byKind = {}
    let total = 0
    for (const row of rows) {
      byTier[row.tier] = (byTier[row.tier] ?? 0) + Number(row.n)
      byKind[row.kind] = (byKind[row.kind] ?? 0) + Number(row.n)
      total += Number(row.n)
    }
    return { total, byTier, byKind, namespace: this.namespace }
  }
}
