import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { CollabStore } from '../src/core/collab.js'
import { createHttpServer } from '../src/http/server.js'
import { createServer } from '../src/mcp/server.js'

const fresh = (namespace = 'p') => new CollabStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-')), 'c.db'), { namespace })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('wake: message seq is monotonic even when created in the same millisecond', () => {
  const c = fresh()
  const seqs = []
  for (let i = 0; i < 10; i++) seqs.push(c.post({ room: 'dev', author: 'a', text: 'm' + i }).seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  assert.equal(new Set(seqs).size, 10)
  assert.equal(c.list('dev', { since: 0, limit: 100 }).length, 10)
  c.close()
})

test('wake: user @all enqueues idle/offline room agents only (running/pending/other room excluded, sender excluded)', () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev', name: 'A', platform: 'claude-code', session: 's1', state: 'idle' })
  c.registerAgent({ agent: 'a2', room: 'dev', name: 'B', platform: 'dsh', session: 's2', state: 'offline' })
  c.registerAgent({ agent: 'a3', room: 'dev', name: 'C', platform: 'claude-code', session: 's3', state: 'running' })
  c.registerAgent({ agent: 'a4', room: 'dev', name: 'D', platform: 'claude-code', session: 's4', state: 'pending' })
  c.registerAgent({ agent: 'a5', room: 'other', name: 'E', platform: 'claude-code', session: 's5', state: 'idle' })
  const m = c.post({ room: 'dev', author: '你', role: 'user', text: '@all 请汇报进度' })
  assert.equal(m.role, 'user')
  assert.equal(m.seq, 1)
  const st = c.wakeStatus('dev')
  assert.equal(st.counts.pending, 2)
  assert.equal(st.agents.length, 4)
  const jobs = c.leaseWake({ room: 'dev', limit: 10 })
  assert.deepEqual(jobs.map((j) => j.agent).sort(), ['a1', 'a2'])
  for (const j of jobs) {
    assert.equal(j.reason, 'at-all')
    assert.equal(j.seq, 1)
    assert.equal(j.attempts, 1)
    assert.match(j.prompt, /强制唤醒/)
    assert.match(j.prompt, /group_read/)
    assert.match(j.prompt, /@all 请汇报进度/)
    assert.equal(j.room, 'dev')
  }
  assert.equal(c.wakeStatus('dev').counts.leased, 2)
  const ack = c.ackWake(jobs[0].id, { status: 'done', leaseToken: jobs[0].leaseToken, attempt: jobs[0].attempts })
  assert.equal(ack.status, 'done')
  assert.equal(c.wakeStatus('dev').counts.done, 1)
  c.close()
})

test('wake: 【协作邀请】 from an agent enqueues all idle room agents except sender; ordinary message does not wake', () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev', platform: 'dsh' })
  c.registerAgent({ agent: 'a2', room: 'dev', platform: 'claude-code', session: 's2' })
  c.registerAgent({ agent: 'a3', room: 'dev', platform: 'claude-code', session: 's3', state: 'running' })
  const normal = c.post({ room: 'dev', author: 'a1', agent: 'a1', text: '普通进度：没有邀请' })
  assert.equal(c.wakeStatus('dev').counts.pending, 0)
  assert.equal(normal.seq, 1)
  const invite = c.post({ room: 'dev', author: 'A', agent: 'a1', text: '【协作邀请 · 9B smoke】请 B 复核 DPO 脚本' })
  assert.equal(invite.seq, 2)
  assert.equal(c.wakeStatus('dev').counts.pending, 1)
  const jobs = c.leaseWake({ limit: 10 })
  assert.deepEqual(jobs.map((j) => j.agent), ['a2'])
  assert.equal(jobs[0].reason, 'invite')
  assert.match(jobs[0].prompt, /协作邀请/)
  assert.match(jobs[0].prompt, /9B smoke/)
  c.close()
})

test('wake: group_read with agent uses persistent seq cursor (no duplicate history)', () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev' })
  c.post({ room: 'dev', author: 'x', text: 'm1' })
  c.post({ room: 'dev', author: 'x', text: 'm2' })
  c.post({ room: 'dev', author: 'x', text: 'm3' })
  const r1 = c.list('dev', { agent: 'a1', limit: 2 })
  assert.deepEqual(r1.map((m) => m.seq), [1, 2])
  const r2 = c.list('dev', { agent: 'a1', limit: 10 })
  assert.deepEqual(r2.map((m) => m.seq), [3])
  assert.equal(c.list('dev', { agent: 'a1' }).length, 0)
  assert.equal(c.getCursor('a1', 'dev'), 3)
  // explicit afterSeq is also supported; old created_at since remains compatible
  assert.deepEqual(c.list('dev', { afterSeq: 0, limit: 10 }).map((m) => m.seq), [1, 2, 3])
  c.close()
})

test('wake: lease is exclusive, expiry re-delivers, ack done/failed/dead works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-'))
  const file = path.join(dir, 'c.db')
  const c1 = new CollabStore(file, { namespace: 'p' })
  const c2 = new CollabStore(file, { namespace: 'p' })
  c1.registerAgent({ agent: 'a1', room: 'dev' })
  c1.registerAgent({ agent: 'a2', room: 'dev' })
  c1.post({ room: 'dev', author: '你', role: 'user', text: '@all ping' })
  const first = c1.leaseWake({ agent: 'a1', leaseMs: 1000, limit: 1 })
  assert.equal(first.length, 1)
  const again = c2.leaseWake({ agent: 'a1', leaseMs: 1000, limit: 1 })
  assert.equal(again.length, 0, 'another process must not lease the same job while its lease is valid')
  const other = c2.leaseWake({ agent: 'a2', leaseMs: 1000, limit: 1 })
  assert.equal(other.length, 1, 'other agent job is independent')
  await sleep(1100)
  const retry = c2.leaseWake({ agent: 'a1', leaseMs: 1000, limit: 1 })
  assert.equal(retry.length, 1)
  assert.equal(retry[0].attempts, 2, 'expired lease is re-delivered with attempts incremented')
  // stale ack from the old attempt must be rejected and leave the new lease intact
  assert.equal(c2.ackWake(first[0].id, { status: 'done', leaseToken: first[0].leaseToken, attempt: first[0].attempts }).ok, false, 'stale leaseToken/attempt rejected')
  assert.equal(c2.db.prepare('SELECT status FROM wake_jobs WHERE id = ?').get(retry[0].id).status, 'leased')
  // current attempt fails at maxAttempts=2 → dead
  const failed = c2.ackWake(retry[0].id, { status: 'failed', error: 'adapter down', maxAttempts: 2, leaseToken: retry[0].leaseToken, attempt: retry[0].attempts })
  assert.equal(failed.status, 'dead')
  assert.equal(c2.wakeStatus('dev').counts.dead, 1)
  const none = c2.leaseWake({ agent: 'a1', limit: 1 })
  assert.equal(none.length, 0)
  c1.close(); c2.close()
})

test('wake HTTP: register → user @all → long-poll wake/next → ack → status', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-http-'))
  const server = createHttpServer({ dbFile: path.join(dir, 'nautilus.db'), defaultNamespace: 'default' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const post = (pathname, body) => fetch(base + pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    let r = await post('/collab/register', { agent: 'wa', room: 'dev', name: 'A', platform: 'claude-code', session: 'sess-wa' })
    assert.equal(r.status, 200)
    await post('/collab/register', { agent: 'wb', room: 'dev', name: 'B', platform: 'dsh', session: 'sess-wb' })
    const posted = await (await post('/group/post', { room: 'dev', author: 'panel', text: '@all 请回话' })).json()
    assert.equal(posted.role, 'user')
    const next = await (await post('/collab/wake/next', { platform: 'claude-code', waitMs: 2000 })).json()
    assert.equal(next.jobs.length, 1)
    assert.equal(next.jobs[0].agent, 'wa')
    assert.equal(next.jobs[0].session, 'sess-wa')
    const ack = await (await post('/collab/wake/ack', { id: next.jobs[0].id, status: 'done', leaseToken: next.jobs[0].leaseToken, attempt: next.jobs[0].attempts })).json()
    assert.equal(ack.status, 'done')
    const st = await (await fetch(base + '/collab/wake/status?room=dev')).json()
    assert.equal(st.counts.done, 1)
    assert.equal(st.counts.pending, 1)
    // group_read cursor over HTTP
    const read1 = await (await fetch(base + '/group/read?room=dev&agent=wb&limit=10')).json()
    assert.equal(read1.messages.length, 1)
    assert.equal(read1.messages[0].seq, 1)
    const read2 = await (await fetch(base + '/group/read?room=dev&agent=wb&limit=10')).json()
    assert.equal(read2.messages.length, 0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('wake CLI: --adapter file leases a job, records it and acks done', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-cli-'))
  const db = path.join(dir, 'collab.db')
  const out = path.join(dir, 'delivered.jsonl')
  const c = new CollabStore(db, { namespace: 'p' })
  c.registerAgent({ agent: 'a1', room: 'dev', name: 'A', platform: 'claude-code', session: 's1' })
  c.post({ room: 'dev', author: 'B', text: '【协作邀请 · 测试】请收到后 group_read' })
  c.close()
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nautilus-wake.js')
  const stdout = execFileSync(process.execPath, [cli, '--db', db, '--namespace', 'p', '--agent', 'a1', '--adapter', 'file', '--out', out, '--once'], { encoding: 'utf8' })
  assert.match(stdout, /"handled":1/)
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const job = JSON.parse(lines[0])
  assert.equal(job.agent, 'a1')
  assert.equal(job.reason, 'invite')
  assert.match(job.prompt, /group_read/)
  const c2 = new CollabStore(db, { namespace: 'p' })
  assert.equal(c2.wakeStatus('dev').counts.done, 1)
  assert.equal(c2.leaseWake({ agent: 'a1' }).length, 0)
  c2.close()
})

test('wake MCP e2e: collab_register → group_post → wake_next → wake_ack → group_read cursor', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-mcp-'))
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nautilus-mcp.js')
  const child = spawn(process.execPath, [cli, '--root', root, '--namespace', 'p', '--tool-profile', 'default'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const waiters = []
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    try { lines.push(JSON.parse(line)) } catch {}
    for (const wake of waiters.splice(0)) wake()
  })
  const request = (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mcp wake test timeout ' + id)), 5000)
      const check = () => {
        const hit = lines.find((m) => m.id === id)
        if (hit) { clearTimeout(timer); resolve(hit) } else waiters.push(check)
      }
      check()
    })
  }
  const call = async (id, name, args) => {
    const r = await request(id, 'tools/call', { name, arguments: args })
    return JSON.parse(r.result.content[0].text)
  }
  try {
    await request(1, 'initialize', { protocolVersion: '2025-06-18' })
    await call(2, 'collab_register', { agent: 'a1', room: 'dev', platform: 'claude-code', session: 's1' })
    await call(3, 'collab_register', { agent: 'a2', room: 'dev', platform: 'claude-code', session: 's2' })
    await call(4, 'group_post', { room: 'dev', author: '你', text: '@all 请回话', agent: 'sender' })
    const n = await call(5, 'wake_next', { platform: 'claude-code', limit: 5 })
    assert.equal(n.jobs.length, 2)
    assert.deepEqual(n.jobs.map((j) => j.agent).sort(), ['a1', 'a2'])
    const ack = await call(6, 'wake_ack', { id: n.jobs[0].id, status: 'done', leaseToken: n.jobs[0].leaseToken, attempt: n.jobs[0].attempts })
    assert.equal(ack.status, 'done')
    const st = await call(7, 'wake_status', { room: 'dev' })
    assert.equal(st.counts.done, 1)
    const a1 = n.jobs[0].agent
    const unread = await call(8, 'group_read', { room: 'dev', agent: a1, limit: 10 })
    assert.equal(unread.length, 1)
    assert.equal(unread[0].seq, 1)
    const empty = await call(9, 'group_read', { room: 'dev', agent: a1, limit: 10 })
    assert.equal(empty.length, 0)
  } finally {
    child.stdin.end()
    await new Promise((resolve) => { child.once('exit', resolve); setTimeout(() => { try { child.kill() } catch {}; resolve() }, 500) })
  }
})

test('wake: HTTP 与 MCP 默认共用同一 collab DB 路径（跨传输可见）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-wake-shared-'))
  const db = path.join(dir, 'nautilus.db')
  const server = createHttpServer({ dbFile: db, defaultNamespace: 'default' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const m = createServer({ dbFile: db, namespace: 'default' })
  try {
    await fetch(base + '/collab/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: 'wa', room: 'dev', platform: 'dsh', state: 'idle' }) })
    const posted = m.tools.group_post({ room: 'dev', author: '用户', text: '@all shared db' })
    assert.equal(posted.role, 'user')
    const st = await (await fetch(base + '/collab/wake/status?room=dev')).json()
    assert.equal(st.counts.pending, 1, 'HTTP must see the wake enqueued through MCP')
    const n = m.tools.wake_next({ agent: 'wa', leaseMs: 5000 })
    assert.equal(n.jobs.length, 1)
    const ack = m.tools.wake_ack({ id: n.jobs[0].id, status: 'done', leaseToken: n.jobs[0].leaseToken, attempt: n.jobs[0].attempts })
    assert.equal(ack.ok, true)
    const st2 = await (await fetch(base + '/collab/wake/status?room=dev')).json()
    assert.equal(st2.counts.done, 1)
    assert.equal(st2.agents.length, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    m.store.close()
  }
})

test('wake: ack 必须有有效租约；pending/过期/已终态不能 ack', () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev' })
  c.post({ room: 'dev', author: '你', role: 'user', text: '@all ping' })
  const id = Number(c.db.prepare('SELECT id FROM wake_jobs LIMIT 1').get().id)
  assert.equal(c.ackWake(id, { status: 'done' }).ok, false, 'pending job cannot be acked')
  assert.equal(c.wakeStatus('dev').counts.pending, 1)
  const [j] = c.leaseWake({ agent: 'a1', leaseMs: 1000 })
  c.db.prepare('UPDATE wake_jobs SET lease_until = 0 WHERE id = ?').run(j.id)
  assert.equal(c.ackWake(j.id, { status: 'done', leaseToken: j.leaseToken, attempt: j.attempts }).ok, false, 'expired lease cannot be acked')
  const [j2] = c.leaseWake({ agent: 'a1', leaseMs: 1000 })
  assert.equal(j2.id, j.id)
  assert.equal(c.ackWake(j.id, { status: 'done', leaseToken: j2.leaseToken, attempt: j2.attempts }).ok, true)
  assert.equal(c.ackWake(j.id, { status: 'failed', leaseToken: j2.leaseToken, attempt: j2.attempts }).ok, false, 'terminal done cannot be reset')
  assert.equal(c.wakeStatus('dev').counts.done, 1)
  c.close()
})

test('wake: 过期重投达到 maxAttempts 后转 dead，不再无限重领', () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev' })
  c.post({ room: 'dev', author: '你', role: 'user', text: '@all ping' })
  const [j] = c.leaseWake({ agent: 'a1', leaseMs: 1000, maxAttempts: 2 })
  c.db.prepare('UPDATE wake_jobs SET lease_until = 0 WHERE id = ?').run(j.id)
  const [j2] = c.leaseWake({ agent: 'a1', leaseMs: 1000, maxAttempts: 2 })
  assert.equal(j2.attempts, 2)
  c.db.prepare('UPDATE wake_jobs SET lease_until = 0 WHERE id = ?').run(j2.id)
  assert.equal(c.leaseWake({ agent: 'a1', leaseMs: 1000, maxAttempts: 2 }).length, 0)
  assert.equal(c.wakeStatus('dev').counts.dead, 1)
  c.close()
})

test('wake rc.11: stale leaseToken/attempt ack rejected harmlessly; new lease still valid', async () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev' })
  c.post({ room: 'dev', author: '你', role: 'user', text: '@all token' })
  const [j1] = c.leaseWake({ agent: 'a1', leaseMs: 1000 })
  assert.ok(j1.leaseToken)
  assert.equal(j1.attempts, 1)
  await sleep(1050)
  const [j2] = c.leaseWake({ agent: 'a1', leaseMs: 30000 })
  assert.equal(j2.id, j1.id)
  assert.equal(j2.attempts, 2)
  assert.notEqual(j2.leaseToken, j1.leaseToken)
  // old worker acks with the old token+attempt while a new lease is active → must be rejected and not disturb it
  const stale = c.ackWake(j1.id, { status: 'done', leaseToken: j1.leaseToken, attempt: j1.attempts })
  assert.equal(stale.ok, false)
  assert.match(stale.error, /stale lease/)
  assert.equal(c.wakeStatus('dev').counts.leased, 1)
  // ack without token / with wrong attempt also rejected
  assert.equal(c.ackWake(j2.id, { status: 'done' }).ok, false)
  assert.equal(c.ackWake(j2.id, { status: 'done', leaseToken: j2.leaseToken, attempt: 1 }).ok, false)
  assert.equal(c.ackWake(j2.id, { status: 'done', leaseToken: 'not-the-token', attempt: 2 }).ok, false)
  // only the current token+attempt can finish it
  const ok = c.ackWake(j2.id, { status: 'done', leaseToken: j2.leaseToken, attempt: j2.attempts })
  assert.equal(ok.ok, true)
  assert.equal(c.wakeStatus('dev').counts.done, 1)
  c.close()
})

test('wake rc.11: failed ack sets next_attempt_at backoff (not immediately re-leasable)', async () => {
  const c = fresh()
  c.registerAgent({ agent: 'a1', room: 'dev' })
  c.post({ room: 'dev', author: '你', role: 'user', text: '@all backoff' })
  const [j1] = c.leaseWake({ agent: 'a1', leaseMs: 5000 })
  const f1 = c.ackWake(j1.id, { status: 'failed', error: 'adapter down', leaseToken: j1.leaseToken, attempt: j1.attempts, retryBackoffMs: 300, maxAttempts: 4 })
  assert.equal(f1.status, 'pending')
  assert.ok(f1.nextAttemptAt > Date.now())
  assert.equal(c.wakeStatus('dev').delayedPending, 1)
  assert.equal(c.leaseWake({ agent: 'a1', maxAttempts: 4 }).length, 0, 'must not re-lease during backoff')
  await sleep(350)
  const [j2] = c.leaseWake({ agent: 'a1', maxAttempts: 4 })
  assert.equal(j2.attempts, 2)
  assert.equal(c.wakeStatus('dev').delayedPending, 0)
  const f2 = c.ackWake(j2.id, { status: 'failed', error: 'adapter down again', leaseToken: j2.leaseToken, attempt: j2.attempts, retryBackoffMs: 300, maxAttempts: 4 })
  assert.equal(f2.status, 'pending')
  assert.ok(f2.retryDelayMs >= 590, 'second backoff doubles to ~600ms')
  c.close()
})
