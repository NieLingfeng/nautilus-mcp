import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS group_messages (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  room TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  evidence TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_room ON group_messages(namespace, room, created_at);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  room TEXT NOT NULL,
  title TEXT NOT NULL,
  options TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_votes (
  plan_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  voter TEXT NOT NULL,
  option TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (plan_id, voter)
);
`

export class CollabStore {
  constructor(file, options = {}) {
    this.namespace = String(options.namespace ?? 'default')
    this.file = file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode=WAL')
    this.db.exec('PRAGMA synchronous=NORMAL')
    this.db.exec(SCHEMA)
  }

  close() { this.db.close() }

  post({ room, author = 'agent', kind = 'message', text, evidence }) {
    if (typeof room !== 'string' || room.trim() === '') throw new Error('room required')
    if (typeof text !== 'string' || text.trim() === '') throw new Error('text required')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    this.db.prepare('INSERT INTO group_messages (id, namespace, room, author, kind, text, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.namespace, room, author, kind, text, evidence ?? null, at)
    return { id, room, author, kind, text, evidence: evidence ?? null, createdAt: at }
  }

  list(room, options = {}) {
    const since = Number(options.since ?? 0)
    const limit = Math.min(100, Math.max(1, Number(options.limit ?? 30)))
    const rows = this.db.prepare('SELECT * FROM group_messages WHERE namespace = ? AND room = ? AND created_at >= ? ORDER BY created_at ASC LIMIT ?')
      .all(this.namespace, room, since, limit)
    return rows.map((r) => ({ id: r.id, room: r.room, author: r.author, kind: r.kind, text: r.text, evidence: r.evidence, createdAt: r.created_at }))
  }

  createPlan({ room, title, options }) {
    if (typeof title !== 'string' || title.trim() === '') throw new Error('title required')
    if (!Array.isArray(options) || options.length < 2 || options.some((o) => typeof o !== 'string' || o.trim() === '')) throw new Error('options requires >=2 strings')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    this.db.prepare('INSERT INTO plans (id, namespace, room, title, options, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, this.namespace, room, title, JSON.stringify(options), at)
    return { id, room, title, options, createdAt: at }
  }

  vote(planId, voter, option) {
    const plan = this.getPlan(planId)
    if (plan === undefined) throw new Error('plan not found')
    if (!plan.options.includes(option)) throw new Error('invalid option')
    this.db.prepare('INSERT INTO plan_votes (plan_id, namespace, voter, option, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(plan_id, voter) DO UPDATE SET option = excluded.option, created_at = excluded.created_at')
      .run(planId, this.namespace, voter, option, Date.now())
    return this.getPlan(planId)
  }

  getPlan(planId) {
    const row = this.db.prepare('SELECT * FROM plans WHERE namespace = ? AND id = ?').get(this.namespace, planId)
    if (row === undefined) return undefined
    const votes = this.db.prepare('SELECT option, COUNT(*) AS n FROM plan_votes WHERE namespace = ? AND plan_id = ? GROUP BY option').all(this.namespace, planId)
    const counts = {}
    for (const option of JSON.parse(row.options)) counts[option] = 0
    for (const v of votes) counts[v.option] = Number(v.n)
    return { id: row.id, room: row.room, title: row.title, options: JSON.parse(row.options), votes: counts, total: Object.values(counts).reduce((a, b) => a + b, 0), createdAt: row.created_at }
  }
}
