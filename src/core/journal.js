import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { openDatabase, execWithRetry } from './sqlite-open.js'
import { isEvalLike, redact } from './safety.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  session TEXT NOT NULL,
  task TEXT,
  tool TEXT NOT NULL,
  args TEXT,
  status TEXT NOT NULL,
  ms INTEGER,
  quality TEXT,
  observation TEXT,
  error TEXT,
  lesson TEXT,
  tags TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_session ON decisions(namespace, session, created_at);
`

const EXTRA_COLUMNS = [
  ['observation', 'TEXT'],
  ['error', 'TEXT'],
  ['lesson', 'TEXT'],
  ['tags', 'TEXT'],
]

function compact(value, max = 1200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cardId(prefix, value) {
  return prefix + '-' + createHash('sha1').update(value).digest('hex').slice(0, 10)
}

export class JournalStore {
  constructor(file, options = {}) {
    this.namespace = String(options.namespace ?? 'default')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = openDatabase(file)
    execWithRetry(this.db, SCHEMA)
    for (const [name, type] of EXTRA_COLUMNS) {
      try { this.db.exec(`ALTER TABLE decisions ADD COLUMN ${name} ${type}`) } catch {}
    }
  }

  close() { this.db.close() }

  log({ session = 'default', task = '', tool, args = '', status = 'ok', ms = null, quality = null, observation = '', error = '', lesson = '', tags = [] }) {
    if (typeof tool !== 'string' || tool.trim() === '') throw new Error('tool required')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    this.db.prepare(`INSERT INTO decisions
      (id, namespace, session, task, tool, args, status, ms, quality, observation, error, lesson, tags, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, this.namespace, String(session), compact(task, 300), tool, compact(args, 800),
      String(status), ms ?? null, quality ?? null, compact(observation, 1200),
      compact(error, 800), compact(lesson, 800), JSON.stringify(Array.isArray(tags) ? tags.slice(0, 8) : []), at,
    )
    return { id, session: String(session), tool, status, ms, quality, createdAt: at }
  }

  list(options = {}) {
    const session = options.session
    const limit = Math.min(200, Math.max(1, Number(options.limit ?? 50)))
    const rows = session
      ? this.db.prepare('SELECT * FROM decisions WHERE namespace = ? AND session = ? ORDER BY created_at DESC LIMIT ?').all(this.namespace, session, limit)
      : this.db.prepare('SELECT * FROM decisions WHERE namespace = ? ORDER BY created_at DESC LIMIT ?').all(this.namespace, limit)
    return rows.map((r) => ({
      id: r.id, session: r.session, task: r.task, tool: r.tool, args: r.args,
      status: r.status, ms: r.ms, quality: r.quality, observation: r.observation,
      error: r.error, lesson: r.lesson, tags: JSON.parse(r.tags || '[]'), createdAt: r.created_at,
    }))
  }

  trajectories() {
    const rows = this.db.prepare('SELECT * FROM decisions WHERE namespace = ? ORDER BY session, created_at').all(this.namespace)
    const sessions = new Map()
    for (const row of rows) {
      const list = sessions.get(row.session) ?? []
      list.push(row)
      sessions.set(row.session, list)
    }
    const out = []
    for (const [session, list] of sessions) {
      const task = list.find((r) => typeof r.task === 'string' && r.task.trim() !== '')?.task ?? ''
      const steps = list.slice(0, 30).map((r) => ({
        tool: r.tool, args: r.args, status: r.status, ms: r.ms, quality: r.quality,
        observation: r.observation, error: r.error, lesson: r.lesson,
      }))
      const failed = steps.some((s) => s.status !== 'ok' || s.quality === 'bad' || (s.error && s.error !== ''))
      const last = steps[steps.length - 1]
      const ok = last !== undefined && last.status === 'ok' && last.quality !== 'bad'
      out.push({ session, task: String(task).slice(0, 300), steps, ok, failed })
    }
    return out
  }

  cards(trajectories = this.trajectories()) {
    const methods = new Map()
    const antis = new Map()
    for (const traj of trajectories) {
      const task = traj.task || '（未记录任务）'
      const successes = traj.steps.filter((s) => s.status === 'ok' && s.quality !== 'bad')
      const failures = traj.steps.filter((s) => s.status !== 'ok' || s.quality === 'bad' || (s.error && s.error !== ''))
      if (successes.length > 0) {
        const steps = successes.map((s) => ({ tool: s.tool, args: s.args, status: s.status, observation: s.observation || '' }))
        const key = task + '|' + steps.map((s) => s.tool + '(' + s.args + ')').join('>')
        if (!methods.has(key)) {
          methods.set(key, {
            id: cardId('m', key), kind: 'method', cardAuthor: 'template', cardGenerator: 'nautilus-journal/v1', title: task, when: task,
            steps, evidence: [traj.session], successCount: 1,
          })
        } else methods.get(key).successCount++
      }
      for (const s of failures) {
        const lesson = s.lesson || `avoid ${s.tool}(${s.args}) -> ${s.status}`
        const key = task + '|' + s.tool + '|' + s.args + '|' + (s.error || s.status)
        if (!antis.has(key)) {
          antis.set(key, {
            id: cardId('a', key), kind: 'anti', cardAuthor: 'template', cardGenerator: 'nautilus-journal/v1', title: 'Avoid: ' + task,
            failedStep: { tool: s.tool, args: s.args, status: s.status },
            error: s.error || '', lesson, evidence: [traj.session],
          })
        }
      }
    }
    return { methods: [...methods.values()], antis: [...antis.values()] }
  }

  export(dir) {
    fs.mkdirSync(dir, { recursive: true })
    const traj = this.trajectories()
      .filter((t) => !isEvalLike(t.task + ' ' + t.session))
      .map((t) => ({
        ...t,
        task: redact(t.task),
        steps: t.steps.map((s) => ({
          ...s,
          args: redact(s.args),
          observation: redact(s.observation),
          error: redact(s.error),
          lesson: redact(s.lesson),
        })),
      }))
    const { methods, antis } = this.cards(traj)
    const write = (name, rows) => fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''))
    write('trajectories.jsonl', traj)
    write('method-cards.jsonl', methods)
    write('anti-cards.jsonl', antis)
    const sft = traj.filter((t) => t.ok).map((t) => {
      const lessonLines = antis
        .filter((a) => a.evidence.includes(t.session))
        .map((a) => `AVOID: ${a.lesson}`)
      const stepLines = t.steps.map((s, i) => {
        const bits = [`${i + 1}. ${s.tool}(${s.args}) -> ${s.status}`]
        if (s.observation) bits.push(`observation: ${s.observation}`)
        if (s.error) bits.push(`error: ${s.error}`)
        if (s.lesson) bits.push(`lesson: ${s.lesson}`)
        return bits.join('\n   ')
      })
      return {
        session: t.session,
        messages: [
          { role: 'system', content: '你是个人编码助手。用工具完成任务；优先复用成功路径，并避开已知反例。' },
          { role: 'user', content: t.task || '（未记录任务）' },
          { role: 'assistant', content: [...lessonLines, ...stepLines].join('\n') },
        ],
      }
    })
    write('agent-sft.jsonl', sft)
    return { trajectories: traj.length, agentSft: sft.length, methodCards: methods.length, antiCards: antis.length }
  }
}
