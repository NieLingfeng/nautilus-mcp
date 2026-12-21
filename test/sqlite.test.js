import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteStore } from '../src/core/sqlite-store.js'

const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-sqlite-')), 'db.sqlite')

test('SQLite 存储与 namespace 隔离', () => {
  const file = dbFile()
  const a = new SqliteStore(file, { namespace: 'proj-a' })
  const b = new SqliteStore(file, { namespace: 'proj-b' })
  a.save({ text: '端口是 40', source: 'user' })
  assert.equal(a.stats().total, 1)
  assert.equal(b.stats().total, 0)
  assert.equal(a.search('端口').length, 1)
  assert.equal(b.search('端口').length, 0)
  a.close(); b.close()
})

test('SQLite 持久化与 tier', () => {
  const file = dbFile()
  const first = new SqliteStore(file, { namespace: 'x' })
  const saved = first.save({ text: '猜测：端口是 3099', source: 'guess' })
  assert.equal(saved.record.tier, 'candidate')
  first.close()
  const second = new SqliteStore(file, { namespace: 'x' })
  assert.equal(second.search('端口').length, 0)
  assert.equal(second.search('端口', { includeCandidates: true }).length, 1)
  const verified = second.verify(saved.record.id, ['journal:1'])
  assert.equal(verified.tier, 'verified')
  assert.equal(second.search('端口').length, 1)
  second.close()
})

test('SQLite 更新记忆正文', () => {
  const file = dbFile()
  const store = new SqliteStore(file, { namespace: 'u' })
  const saved = store.save({ text: '旧正文', source: 'user' })
  const updated = store.update(saved.record.id, { text: '新正文' })
  assert.equal(updated.text, '新正文')
  assert.equal(store.get(saved.record.id).text, '新正文')
  store.close()
})

test('SQLite 多进程并发写：WAL + busy_timeout 不丢写', async () => {
  const { spawn } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-sqlite-conc-'))
  const file = path.join(dir, 'db.sqlite')
  const mod = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'core', 'sqlite-store.js')).href
  const worker = (n) => new Promise((resolve, reject) => {
    const code = `import { SqliteStore } from ${JSON.stringify(mod)}; const s = new SqliteStore(process.env.DB, { namespace: 'conc' }); for (let i = 0; i < 25; i++) s.save({ text: 'worker-' + process.env.W + '-fact-' + i, source: 'user' }); s.close();`
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, DB: file, W: String(n) }, stdio: 'inherit' })
    child.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('worker ' + n + ' exit ' + c))))
  })
  await Promise.all([worker(1), worker(2), worker(3), worker(4)])
  const store = new SqliteStore(file, { namespace: 'conc' })
  assert.equal(store.stats().total, 100)
  store.close()
})

test('SQLite 多进程冷启动反复竞态（5 轮 × 4 进程，SqliteStore+JournalStore）', async () => {
  const { spawn } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const storeUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'core', 'sqlite-store.js')).href
  const journalUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'core', 'journal.js')).href
  for (let round = 0; round < 5; round += 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-sqlite-cold-'))
    const file = path.join(dir, 'db.sqlite')
    await Promise.all([1, 2, 3, 4].map((w) => new Promise((resolve, reject) => {
      const code = `import { SqliteStore } from ${JSON.stringify(storeUrl)}; import { JournalStore } from ${JSON.stringify(journalUrl)}; const s = new SqliteStore(process.env.DB, { namespace: 'cold' }); s.save({ text: 'cold-' + process.env.W, source: 'user' }); const j = new JournalStore(process.env.DB + '-journal.db', { namespace: 'cold' }); j.log({ session: 's', task: 't', tool: 'bash', args: 'x', status: 'ok' }); s.close(); j.close();`
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, DB: file, W: String(w) }, stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      child.stderr.on('data', (d) => { err += d.toString() })
      child.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('round ' + round + ' worker ' + w + ': ' + err.slice(0, 200)))))
    })))
  }
})

test('SQLite 并发同文 save：UNIQUE 竞态回退为 duplicate，不丢不错', async () => {
  const { spawn } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-sqlite-same-'))
  const file = path.join(dir, 'db.sqlite')
  const mod = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'core', 'sqlite-store.js')).href
  await Promise.all([1, 2, 3, 4].map((w) => new Promise((resolve, reject) => {
    const code = `import { SqliteStore } from ${JSON.stringify(mod)}; const s = new SqliteStore(process.env.DB, { namespace: 'same' }); for (let i = 0; i < 10; i++) s.save({ text: 'same concurrent text', source: 'user' }); s.close();`
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, DB: file }, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('worker ' + w + ': ' + err.slice(0, 200)))))
  })))
  const store = new SqliteStore(file, { namespace: 'same' })
  assert.equal(store.stats().total, 1)
  store.close()
})

test('Protocol 多进程首次 secret 初始化：salt 竞态不报 UNIQUE', async () => {
  const { spawn } = await import('node:child_process')
  const { pathToFileURL } = await import('node:url')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-salt-'))
  const file = path.join(dir, 'protocol.db')
  const mod = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'core', 'protocol.js')).href
  await Promise.all([1, 2, 3, 4].map((w) => new Promise((resolve, reject) => {
    const code = `import { ProtocolStore } from ${JSON.stringify(mod)}; const p = new ProtocolStore(process.env.DB, { namespace: 'p', secret: 's3cret' }); p.create({ title: 't-' + process.env.W, body: 'body-' + process.env.W }); p.close();`
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, DB: file, W: String(w) }, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (d) => { err += d.toString() })
    child.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('worker ' + w + ': ' + err.slice(0, 200)))))
  })))
  const { ProtocolStore } = await import('../src/core/protocol.js')
  const p = new ProtocolStore(file, { namespace: 'p', secret: 's3cret' })
  assert.equal(p.db.prepare('SELECT COUNT(*) AS c FROM protocols').get().c, 4)
  p.close()
})
