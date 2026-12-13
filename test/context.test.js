import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/core/store.js'
import { buildContext } from '../src/adapters/context.js'

const fresh = () => new MemoryStore(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-ctx-')))

test('context 只包含 verified', () => {
  const store = fresh()
  store.save({ text: '错误前缀是 [NAUT]', source: 'user' })
  store.save({ text: '猜测：前缀是 X', source: 'guess' })
  const ctx = buildContext(store, { query: '前缀' })
  assert.match(ctx.text, /\[NAUT\]/)
  assert.ok(!ctx.text.includes('猜测'))
})

test('context 遵守 maxChars 预算', () => {
  const store = fresh()
  for (let i = 0; i < 20; i++) store.save({ text: '规则 ' + i + '：' + 'x'.repeat(80), source: 'user' })
  const ctx = buildContext(store, { query: '规则', maxChars: 300 })
  assert.ok(ctx.chars <= 300)
  assert.ok(ctx.hits.length >= 1)
})

test('空 query 返回最近 verified', () => {
  const store = fresh()
  store.save({ text: '偏好：先给结论', source: 'user' })
  const ctx = buildContext(store, {})
  assert.match(ctx.text, /先给结论/)
})
