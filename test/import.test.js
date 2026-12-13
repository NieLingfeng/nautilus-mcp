import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { importMemories } from '../src/core/import.js'

test('导入旧库：无 tier 的语义记忆按 verified 处理，trace 默认跳过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-import-'))
  const from = path.join(dir, 'memories.jsonl')
  const to = path.join(dir, 'new')
  fs.writeFileSync(from, [
    JSON.stringify({ text: '旧事实：端口是 40', kind: 'fact' }),
    JSON.stringify({ text: '旧猜测：端口是 3099', kind: 'note', source: 'guess', tier: 'candidate' }),
    JSON.stringify({ text: '[用户] hi\n[助手] hello', kind: 'trace' }),
  ].join('\n') + '\n')
  const result = importMemories({ from, to })
  assert.equal(result.imported, 2)
  assert.equal(result.skippedTrace, 1)
  assert.equal(result.after, 2)
})

test('includeTraces 可以导入 trace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-import-'))
  const from = path.join(dir, 'memories.jsonl')
  const to = path.join(dir, 'new')
  fs.writeFileSync(from, JSON.stringify({ text: '[用户] hi\n[助手] hello', kind: 'trace', tier: 'candidate' }) + '\n')
  const result = importMemories({ from, to, includeTraces: true })
  assert.equal(result.imported, 1)
})

import { importJournal } from '../src/core/import.js'

test('导入 DSH journal：跳过评测会话', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-jimport-'))
  const from = path.join(dir, 'journal.jsonl')
  const to = path.join(dir, 'journal.db')
  fs.writeFileSync(from, [
    JSON.stringify({ session: 's1', tool: 'bash', precondition: '修 bug | npm test', observation: { status: 'ok', ms: 10 }, quality: 'good' }),
    JSON.stringify({ session: 's1', tool: 'bash', precondition: '只输出答案', status: 'ok' }),
  ].join('\n') + '\n')
  const result = importJournal({ from, to })
  assert.equal(result.imported, 1)
  assert.equal(result.skipped, 1)
})
