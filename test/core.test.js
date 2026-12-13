import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore, redact } from '../src/core/store.js'

const fresh = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-core-'))
  return new MemoryStore(root)
}

test('source=user 记为 verified，guess 记为 candidate', () => {
  const store = fresh()
  const a = store.save({ text: '端口是 40', source: 'user' })
  const b = store.save({ text: '猜测：端口是 3099', source: 'guess' })
  assert.equal(a.record.tier, 'verified')
  assert.equal(b.record.tier, 'candidate')
})

test('默认召回只返回 verified', () => {
  const store = fresh()
  store.save({ text: '端口是 40', source: 'user' })
  store.save({ text: '猜测：端口是 3099', source: 'guess' })
  const hits = store.search('端口')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].record.text, '端口是 40')
})

test('includeCandidates 可以拿到候选并标注 tier', () => {
  const store = fresh()
  store.save({ text: '端口是 40', source: 'user' })
  store.save({ text: '猜测：端口是 3099', source: 'guess' })
  const hits = store.search('端口', { includeCandidates: true })
  assert.equal(hits.length, 2)
  assert.deepEqual(hits.map((h) => h.record.tier).sort(), ['candidate', 'verified'])
})

test('重复文本去重', () => {
  const store = fresh()
  const a = store.save({ text: '同样的记忆', source: 'user' })
  const b = store.save({ text: '同样的记忆', source: 'user' })
  assert.equal(a.duplicate, false)
  assert.equal(b.duplicate, true)
  assert.equal(store.stats().total, 1)
})

test('密钥会被脱敏', () => {
  assert.match(redact('key sk-abcdefghijklmnopqrstuvwx'), /\[REDACTED\]/)
  const store = fresh()
  const saved = store.save({ text: 'token: sk-abcdefghijklmnopqrstuvwx', source: 'user' })
  assert.ok(!saved.record.text.includes('sk-abcdefghijklmnopqrstuvwx'))
})

test('memory_verify 需要证据并升级 tier', () => {
  const store = fresh()
  const saved = store.save({ text: '候选事实', source: 'guess' })
  assert.equal(saved.record.tier, 'candidate')
  assert.throws(() => store.verify(saved.record.id, []))
  const verified = store.verify(saved.record.id, ['journal:1'])
  assert.equal(verified.tier, 'verified')
  assert.deepEqual(verified.evidenceRefs, ['journal:1'])
})

test('forget 删除并持久化', () => {
  const store = fresh()
  const saved = store.save({ text: '要删掉的', source: 'user' })
  assert.equal(store.forget(saved.record.id), true)
  assert.equal(store.stats().total, 0)
})
