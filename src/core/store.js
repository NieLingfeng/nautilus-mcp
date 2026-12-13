import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const TIERS = ['candidate', 'corroborated', 'verified']
export const TIER_RANK = { candidate: 1, corroborated: 2, verified: 3 }
const SECRET_PATTERNS = [
  /(sk-[A-Za-z0-9]{12,})/g,
  /(api[_-]?key\s*[:=]\s*)([^\s,;]{8,})/gi,
  /(token\s*[:=]\s*)([^\s,;]{16,})/gi,
  /(密码\s*[:：]\s*)(\S+)/g,
]

export function redact(text) {
  let out = String(text ?? '')
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m, a, b) => (b ? a + '[REDACTED]' : '[REDACTED]'))
  return out
}

export function normalizeText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

export function tokenize(text) {
  const value = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const word of value.match(/[a-z0-9_./-]{2,}/g) ?? []) tokens.add(word)
  const cjk = value.match(/[\u4e00-\u9fff]/g) ?? []
  for (let i = 0; i < cjk.length - 1; i++) tokens.add(cjk[i] + cjk[i + 1])
  return tokens
}

export function normalizeRecord(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const text = normalizeText(raw.text)
  if (text === '') return undefined
  const kind = typeof raw.kind === 'string' ? raw.kind : 'note'
  const layer = raw.layer === 'episodic' ? 'episodic' : 'semantic'
  const source = ['user', 'observation', 'inference', 'guess'].includes(raw.source) ? raw.source : undefined
  const verified = raw.verified === true ? true : raw.verified === false ? false : undefined
  const tier = TIERS.includes(raw.tier)
    ? raw.tier
    : verified === true || source === 'user'
      ? 'verified'
      : verified === false
        ? ((raw.reproducedBy ?? []).length >= 3 ? 'corroborated' : 'candidate')
        : 'candidate'
  return {
    v: 2,
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : randomUUID().slice(0, 8),
    layer,
    kind,
    text: redact(text),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((x) => typeof x === 'string').slice(0, 20) : [],
    entities: Array.isArray(raw.entities) ? raw.entities.filter((x) => typeof x === 'string').slice(0, 20) : [],
    confidence: Number.isFinite(raw.confidence) ? Math.min(1, Math.max(0, raw.confidence)) : undefined,
    source,
    verified,
    tier,
    evidenceRefs: Array.isArray(raw.evidenceRefs) ? raw.evidenceRefs.filter((x) => typeof x === 'string').slice(0, 8) : [],
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Number.now ?? Date.now(),
  }
}

export class MemoryStore {
  constructor(root) {
    this.root = root
    this.file = path.join(root, 'memories.jsonl')
    this.records = []
    this.byId = new Map()
    fs.mkdirSync(root, { recursive: true })
    this.load()
  }

  load() {
    if (!fs.existsSync(this.file)) return
    for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      let parsed
      try { parsed = JSON.parse(line) } catch { continue }
      // 旧记录没有 tier/verified：按历史兼容视为 verified
      if (parsed.tier === undefined && parsed.verified === undefined) parsed.tier = 'verified'
      const record = normalizeRecord(parsed)
      if (record === undefined) continue
      this.records.push(record)
      this.byId.set(record.id, record)
    }
  }

  persistAll() {
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, this.records.map((r) => JSON.stringify(r)).join('\n') + (this.records.length ? '\n' : ''))
    fs.renameSync(tmp, this.file)
  }

  save(input) {
    const record = normalizeRecord(input)
    if (record === undefined) throw new Error('text is required')
    const key = record.text.replace(/\s+/g, ' ')
    if (this.records.some((r) => r.text.replace(/\s+/g, ' ') === key)) return { duplicate: true, record: this.records.find((r) => r.text.replace(/\s+/g, ' ') === key) }
    this.records.push(record)
    this.byId.set(record.id, record)
    fs.appendFileSync(this.file, JSON.stringify(record) + '\n')
    return { duplicate: false, record }
  }

  get(id) { return this.byId.get(id) }

  forget(id) {
    const index = this.records.findIndex((r) => r.id === id)
    if (index < 0) return false
    this.records.splice(index, 1)
    this.byId.delete(id)
    this.persistAll()
    return true
  }

  update(id, patch = {}) {
    const record = this.get(id)
    if (record === undefined) return undefined
    const text = typeof patch.text === 'string' && patch.text.trim() !== '' ? patch.text.trim() : record.text
    const key = text.replace(/\s+/g, ' ')
    if (this.records.some((r) => r.id !== id && r.text.replace(/\s+/g, ' ') === key)) throw new Error('duplicate memory text')
    record.text = text
    if (Array.isArray(patch.tags)) record.tags = patch.tags
    if (Array.isArray(patch.entities)) record.entities = patch.entities
    if (patch.confidence !== undefined) record.confidence = patch.confidence
    if (patch.source !== undefined) record.source = patch.source
    if (patch.tier !== undefined) record.tier = patch.tier
    if (Array.isArray(patch.evidenceRefs)) record.evidenceRefs = patch.evidenceRefs
    record.updatedAt = Date.now()
    this.persistAll()
    return record
  }

  verify(id, evidenceRefs) {
    const record = this.byId.get(id)
    if (record === undefined) return undefined
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) throw new Error('evidenceRefs required')
    record.tier = 'verified'
    record.verified = true
    record.evidenceRefs = evidenceRefs.slice(0, 8)
    record.updatedAt = Date.now()
    this.persistAll()
    return record
  }

  search(query, options = {}) {
    const minTier = TIERS.includes(options.minTier) ? options.minTier : 'verified'
    const minRank = options.includeCandidates ? 0 : TIER_RANK[minTier]
    const limit = Math.min(50, Math.max(1, options.limit ?? 10))
    const q = tokenize(query)
    if (q.size === 0) return this.records.filter((r) => TIER_RANK[r.tier] >= minRank).slice(-limit).reverse()
    const scored = []
    for (const record of this.records) {
      if (TIER_RANK[record.tier] < minRank) continue
      const tokens = tokenize(record.text + ' ' + record.tags.join(' ') + ' ' + record.entities.join(' '))
      let matched = 0
      for (const token of q) if (tokens.has(token)) matched += 1
      if (matched === 0) continue
      const score = matched / q.size + (TIER_RANK[record.tier] - 1) * 0.05 + (record.confidence ?? 0.5) * 0.05
      scored.push({ record, score })
    }
    scored.sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt)
    return scored.slice(0, limit)
  }

  list(options = {}) {
    let rows = this.records.slice()
    if (options.tier) rows = rows.filter((r) => r.tier === options.tier)
    if (options.kind) rows = rows.filter((r) => r.kind === options.kind)
    rows.sort((a, b) => b.updatedAt - a.updatedAt)
    return rows.slice(0, Math.min(200, options.limit ?? 50))
  }

  stats() {
    const byTier = {}
    const byKind = {}
    for (const r of this.records) {
      byTier[r.tier] = (byTier[r.tier] ?? 0) + 1
      byKind[r.kind] = (byKind[r.kind] ?? 0) + 1
    }
    return { total: this.records.length, byTier, byKind }
  }
}
