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
