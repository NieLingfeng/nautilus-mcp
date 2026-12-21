import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDatabase, execWithRetry, isBusyError, sleepSync } from './sqlite-open.js'
import { buildWakePrompt, isUserAuthored, wakeReasonFor } from './wake.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS group_messages (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  room TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  evidence TEXT,
  created_at INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'agent',
  agent TEXT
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
CREATE TABLE IF NOT EXISTS collab_agents (
  namespace TEXT NOT NULL,
  room TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  session_ref TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'idle',
  last_seen INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (namespace, room, agent_id)
);
CREATE TABLE IF NOT EXISTS collab_cursors (
  namespace TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  room TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (namespace, agent_id, room)
);
CREATE TABLE IF NOT EXISTS wake_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  namespace TEXT NOT NULL,
  room TEXT NOT NULL,
  seq INTEGER NOT NULL,
  target_agent TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_error TEXT,
  UNIQUE (namespace, room, seq, target_agent)
);
CREATE INDEX IF NOT EXISTS idx_wake_lease ON wake_jobs(namespace, status, lease_until);
CREATE INDEX IF NOT EXISTS idx_wake_agent ON wake_jobs(namespace, target_agent, status);
`

const AGENT_STATES = new Set(['idle', 'running', 'pending', 'offline'])

function messageFromRow(r) {
  return {
    id: r.id,
    seq: Number(r.seq ?? 0),
    room: r.room,
    author: r.author,
    kind: r.kind,
    text: r.text,
    evidence: r.evidence ?? null,
    role: r.role ?? 'agent',
    agent: r.agent ?? null,
    createdAt: Number(r.created_at),
  }
}

function agentFromRow(r) {
  return {
    agent: r.agent_id,
    room: r.room,
    name: r.name ?? '',
    platform: r.platform ?? '',
    session: r.session_ref ?? '',
    state: r.state,
    lastSeen: Number(r.last_seen),
  }
}

export class CollabStore {
  constructor(file, options = {}) {
    this.namespace = String(options.namespace ?? 'default')
    this.file = file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = openDatabase(file)
    execWithRetry(this.db, SCHEMA)
    // 旧库迁移：补 role / agent 列（CREATE TABLE IF NOT EXISTS 不会改已有表）。
    const cols = this.db.prepare('PRAGMA table_info(group_messages)').all().map((c) => c.name)
    if (!cols.includes('role')) execWithRetry(this.db, "ALTER TABLE group_messages ADD COLUMN role TEXT NOT NULL DEFAULT 'agent'")
    if (!cols.includes('agent')) execWithRetry(this.db, 'ALTER TABLE group_messages ADD COLUMN agent TEXT')
    // rc.11：wake_jobs 租约令牌 + failed 退避时刻（旧 rc.10 库自动补列）。
    const wakeCols = this.db.prepare('PRAGMA table_info(wake_jobs)').all().map((c) => c.name)
    if (!wakeCols.includes('lease_token')) execWithRetry(this.db, 'ALTER TABLE wake_jobs ADD COLUMN lease_token TEXT')
    if (!wakeCols.includes('next_attempt_at')) execWithRetry(this.db, 'ALTER TABLE wake_jobs ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0')
  }

  close() { this.db.close() }

  // ── 群消息 ───────────────────────────────────────────────────────────────
  post({ room, author = 'agent', kind = 'message', text, evidence, role, fromUser, agent }) {
    if (typeof room !== 'string' || room.trim() === '') throw new Error('room required')
    if (typeof text !== 'string' || text.trim() === '') throw new Error('text required')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    const user = role === 'user' || fromUser === true || isUserAuthored({ role, author })
    const storedRole = user ? 'user' : 'agent'
    const sender = typeof agent === 'string' && agent !== '' ? agent : null
    this.db.prepare('INSERT INTO group_messages (id, namespace, room, author, kind, text, evidence, created_at, role, agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.namespace, room, author, kind, text, evidence ?? null, at, storedRole, sender)
    const seqRow = this.db.prepare('SELECT rowid AS seq FROM group_messages WHERE namespace = ? AND room = ? AND id = ?').get(this.namespace, room, id)
    const seq = Number(seqRow?.seq ?? 0)
    const message = { id, seq, room, author, kind, text, evidence: evidence ?? null, role: storedRole, agent: sender, createdAt: at }
    const reason = wakeReasonFor(message)
    if (reason) this.enqueueWake(message, reason)
    return message
  }

  /** Backwards compatible list(): old callers pass {since(created_at),limit}; new callers can pass {agent,afterSeq}. */
  list(room, options = {}) {
    const limit = Math.min(200, Math.max(1, Number(options.limit ?? 30)))
    const agent = options.agent === undefined || options.agent === null || options.agent === '' ? null : String(options.agent)
    const afterRaw = options.afterSeq ?? options.sinceSeq
    const hasAfter = afterRaw !== undefined && afterRaw !== null && Number.isFinite(Number(afterRaw))
    const hasSince = Object.prototype.hasOwnProperty.call(options, 'since') && options.since !== undefined && options.since !== null && options.since !== ''
    let rows
    if (agent !== null && !hasAfter && !hasSince) {
      // 增量的持久游标：只返回上次读到的 seq 之后的未读消息。
      const cursor = this.getCursor(agent, room)
      rows = this.db.prepare('SELECT rowid AS seq, * FROM group_messages WHERE namespace = ? AND room = ? AND rowid > ? ORDER BY rowid ASC LIMIT ?')
        .all(this.namespace, room, cursor, limit)
      if (rows.length > 0) this.setCursor(agent, room, Number(rows[rows.length - 1].seq))
    } else if (hasAfter) {
      rows = this.db.prepare('SELECT rowid AS seq, * FROM group_messages WHERE namespace = ? AND room = ? AND rowid > ? ORDER BY rowid ASC LIMIT ?')
        .all(this.namespace, room, Number(afterRaw), limit)
      if (agent !== null && rows.length > 0) this.setCursor(agent, room, Number(rows[rows.length - 1].seq))
    } else {
      const since = Number(options.since ?? 0)
      rows = this.db.prepare('SELECT rowid AS seq, * FROM group_messages WHERE namespace = ? AND room = ? AND created_at >= ? ORDER BY created_at ASC, rowid ASC LIMIT ?')
        .all(this.namespace, room, since, limit)
      if (agent !== null && rows.length > 0) this.setCursor(agent, room, Number(rows[rows.length - 1].seq))
    }
    return rows.map(messageFromRow)
  }

  // ── Agent registry / cursors ────────────────────────────────────────────
  registerAgent(input = {}) {
    const agent = String(input.agent ?? input.agentId ?? '').trim()
    const room = String(input.room ?? '').trim()
    if (agent === '') throw new Error('agent required')
    if (room === '') throw new Error('room required')
    const state = AGENT_STATES.has(input.state) ? input.state : 'idle'
    const now = Date.now()
    const name = String(input.name ?? '').slice(0, 80)
    const platform = String(input.platform ?? input.adapter ?? '').slice(0, 40)
    const session = String(input.session ?? input.sessionRef ?? '').slice(0, 200)
    this.db.prepare(`INSERT INTO collab_agents (namespace, room, agent_id, name, platform, session_ref, state, last_seen, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(namespace, room, agent_id) DO UPDATE SET
        name = excluded.name, platform = excluded.platform, session_ref = excluded.session_ref,
        state = excluded.state, last_seen = excluded.last_seen`)
      .run(this.namespace, room, agent, name, platform, session, state, now, now)
    return { agent, room, name, platform, session, state, lastSeen: now }
  }

  listAgents(room) {
    const rows = room === undefined || room === null || room === ''
      ? this.db.prepare('SELECT * FROM collab_agents WHERE namespace = ? ORDER BY room, agent_id').all(this.namespace)
      : this.db.prepare('SELECT * FROM collab_agents WHERE namespace = ? AND room = ? ORDER BY agent_id').all(this.namespace, room)
    return rows.map(agentFromRow)
  }

  getCursor(agent, room) {
    const row = this.db.prepare('SELECT last_seq FROM collab_cursors WHERE namespace = ? AND agent_id = ? AND room = ?').get(this.namespace, String(agent), room)
    return Number(row?.last_seq ?? 0)
  }

  setCursor(agent, room, seq) {
    const value = Math.max(0, Number(seq) || 0)
    this.db.prepare(`INSERT INTO collab_cursors (namespace, agent_id, room, last_seq, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(namespace, agent_id, room) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), updated_at = excluded.updated_at`)
      .run(this.namespace, String(agent), room, value, Date.now())
    return this.getCursor(agent, room)
  }

  // ── Wake queue ──────────────────────────────────────────────────────────
  /** Called from post(): enqueue one wake job per idle/offline registered agent in the room (excluding sender). */
  enqueueWake(message, reason = wakeReasonFor(message)) {
    if (!reason) return 0
    const now = Date.now()
    const agents = this.db.prepare('SELECT * FROM collab_agents WHERE namespace = ? AND room = ?').all(this.namespace, message.room)
    const stmt = this.db.prepare(`INSERT OR IGNORE INTO wake_jobs (namespace, room, seq, target_agent, reason, status, attempts, lease_until, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?)`)
    let queued = 0
    for (const a of agents) {
      if (message.agent !== null && message.agent !== undefined && a.agent_id === String(message.agent)) continue
      if (a.state === 'running' || a.state === 'pending') continue
      const result = stmt.run(this.namespace, message.room, message.seq, a.agent_id, reason, now, now)
      if (Number(result.changes) > 0) queued += 1
    }
    return queued
  }

  /**
   * Lease up to `limit` due wake jobs. Only a leased job can be acked. Expired leased jobs are re-offered
   * (attempts increments), which makes delivery at-least-once; group_read cursor + (room,seq,agent) unique make it idempotent.
   */
  leaseWake(options = {}) {
    const limit = Math.min(50, Math.max(1, Number(options.limit ?? 5)))
    const leaseMs = Math.max(1000, Math.min(3_600_000, Number(options.leaseMs ?? 30_000)))
    const agent = options.agent === undefined || options.agent === null || options.agent === '' ? null : String(options.agent)
    const platform = options.platform === undefined || options.platform === null || options.platform === '' ? null : String(options.platform)
    const maxAttempts = Math.max(1, Number(options.maxAttempts ?? 3) || 3)
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const now = Date.now()
        const conditions = ["w.namespace = ?", "((w.status = 'pending' AND w.next_attempt_at <= ?) OR (w.status = 'leased' AND w.lease_until <= ?))"]
        const params = [this.namespace, now, now]
        if (agent !== null) { conditions.push('w.target_agent = ?'); params.push(agent) }
        if (platform !== null) { conditions.push('a.platform = ?'); params.push(platform) }
        let rows
        let tokens = []
        this.db.exec('BEGIN IMMEDIATE')
        try {
          this.db.prepare("UPDATE wake_jobs SET status = 'dead', last_error = 'lease attempts exhausted', lease_token = NULL, next_attempt_at = 0, updated_at = ? WHERE namespace = ? AND status = 'leased' AND lease_until <= ? AND attempts >= ?").run(now, this.namespace, now, maxAttempts)
          rows = this.db.prepare(`SELECT w.*, m.author AS msg_author, m.text AS msg_text, m.kind AS msg_kind, m.created_at AS msg_created_at, m.id AS message_id,
              COALESCE(a.name, '') AS agent_name, COALESCE(a.platform, '') AS agent_platform, COALESCE(a.session_ref, '') AS agent_session
            FROM wake_jobs w
            LEFT JOIN collab_agents a ON a.namespace = w.namespace AND a.room = w.room AND a.agent_id = w.target_agent
            JOIN group_messages m ON m.rowid = w.seq AND m.namespace = w.namespace AND m.room = w.room
            WHERE ${conditions.join(' AND ')}
            ORDER BY w.seq ASC, w.id ASC LIMIT ?`).all(...params, limit)
          tokens = rows.map(() => randomUUID())
          const upd = this.db.prepare("UPDATE wake_jobs SET status = 'leased', attempts = attempts + 1, lease_until = ?, lease_token = ?, next_attempt_at = 0, updated_at = ? WHERE id = ?")
          rows.forEach((r, i) => upd.run(now + leaseMs, tokens[i], now, r.id))
          this.db.exec('COMMIT')
        } catch (error) {
          try { this.db.exec('ROLLBACK') } catch {}
          throw error
        }
        return rows.map((r, i) => {
          const job = {
            id: Number(r.id), agent: String(r.target_agent), agentName: String(r.agent_name || ''), platform: String(r.agent_platform || ''),
            session: String(r.agent_session || ''), room: r.room, seq: Number(r.seq), messageId: String(r.message_id),
            reason: r.reason, author: String(r.msg_author), text: String(r.msg_text), messageKind: String(r.msg_kind),
            createdAt: Number(r.msg_created_at), attempts: Number(r.attempts) + 1, leaseUntil: now + leaseMs, leaseToken: tokens[i],
          }
          job.prompt = buildWakePrompt(job)
          return job
        })
      } catch (error) {
        if (!isBusyError(error)) throw error
        sleepSync(Math.min(150, 15 + attempt * 5))
      }
    }
    throw new Error('wake lease busy: could not acquire after retries')
  }

  ackWake(id, options = {}) {
    const jobId = Number(id)
    if (!Number.isFinite(jobId)) throw new Error('wake job id required')
    const status = ['done', 'failed', 'skipped'].includes(options.status) ? options.status : 'done'
    const leaseToken = options.leaseToken ?? options.token
    const attempt = Number(options.attempt ?? options.attempts)
    if (typeof leaseToken !== 'string' || leaseToken === '') return { ok: false, id: jobId, error: 'leaseToken required' }
    if (!Number.isFinite(attempt) || attempt < 1) return { ok: false, id: jobId, error: 'attempt required' }
    const row = this.db.prepare('SELECT * FROM wake_jobs WHERE namespace = ? AND id = ?').get(this.namespace, jobId)
    if (row === undefined) return { ok: false, id: jobId, error: 'wake job not found' }
    // 只有当前有效租约能 ack：pending/已终态/过期租约都拒绝，防止旧 worker 误关新投递
    if (row.status !== 'leased') return { ok: false, id: jobId, error: 'job not leased (status=' + row.status + ')' }
    const now = Date.now()
    if (Number(row.lease_until) <= now) return { ok: false, id: jobId, error: 'lease expired' }
    // stale-ack 守卫：旧 attempt 的 ack 即使 job 已被重新租出也不能成功（leaseToken 每次租约新生成 + attempt 一起校验）。
    if (row.lease_token !== leaseToken || Number(row.attempts) !== attempt) return { ok: false, id: jobId, error: 'stale lease (leaseToken/attempt mismatch)' }
    const maxAttempts = Math.max(1, Number(options.maxAttempts ?? 3) || 3)
    let nextStatus = status
    let nextAttemptAt = 0
    if (status === 'failed') {
      if (Number(row.attempts) >= maxAttempts) nextStatus = 'dead'
      else {
        nextStatus = 'pending'
        // failed 退避：默认 15s 起指数增长（cap 5min）；测试可用 retryBackoffMs 覆盖。
        const base = Number.isFinite(Number(options.retryBackoffMs)) ? Math.max(0, Number(options.retryBackoffMs)) : 15000
        nextAttemptAt = now + Math.min(300000, base * 2 ** Math.max(0, Number(row.attempts) - 1))
      }
    }
    const result = this.db.prepare("UPDATE wake_jobs SET status = ?, lease_until = 0, lease_token = NULL, next_attempt_at = ?, updated_at = ?, last_error = ? WHERE namespace = ? AND id = ? AND status = 'leased' AND lease_token = ? AND attempts = ? AND lease_until > ?")
      .run(nextStatus, nextAttemptAt, now, options.error === undefined ? (status === 'skipped' ? 'skipped' : null) : String(options.error).slice(0, 500), this.namespace, jobId, leaseToken, attempt, now)
    if (Number(result.changes) === 0) return { ok: false, id: jobId, error: 'lease lost' }
    return { ok: true, id: jobId, status: nextStatus, attempts: Number(row.attempts), targetAgent: row.target_agent, reason: row.reason, nextAttemptAt: nextAttemptAt || null, retryDelayMs: nextAttemptAt > now ? nextAttemptAt - now : 0 }
  }

  wakeStatus(room) {
    const now = Date.now()
    const where = room === undefined || room === null || room === '' ? 'namespace = ?' : 'namespace = ? AND room = ?'
    const args = room === undefined || room === null || room === '' ? [this.namespace] : [this.namespace, room]
    const rows = this.db.prepare(`SELECT status, COUNT(*) AS n FROM wake_jobs WHERE ${where} GROUP BY status`).all(...args)
    const counts = { pending: 0, leased: 0, done: 0, skipped: 0, failed: 0, dead: 0 }
    for (const r of rows) counts[r.status] = Number(r.n)
    const expired = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM wake_jobs WHERE ${where} AND status = 'leased' AND lease_until <= ?`).get(...args, now).n)
    const delayed = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM wake_jobs WHERE ${where} AND status = 'pending' AND next_attempt_at > ?`).get(...args, now).n)
    return { room: room ?? null, counts, expiredLeases: expired, delayedPending: delayed, agents: this.listAgents(room ?? undefined) }
  }

  // ── Plans (unchanged) ───────────────────────────────────────────────────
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
