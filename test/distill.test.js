import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDistillSet } from '../src/core/distill.js'

function writeJsonl(file, rows) { fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n') }

test('distill: 切分 train/eval 并生成 method/anti 样本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-distill-'))
  const sft = Array.from({ length: 20 }, (_, i) => ({ messages: [
    { role: 'system', content: 'sys' }, { role: 'user', content: '事实 ' + i }, { role: 'assistant', content: '答案 ' + i },
  ] }))
  const agent = Array.from({ length: 6 }, (_, i) => ({ session: 's' + i, messages: [
    { role: 'system', content: 'sys' }, { role: 'user', content: '任务 ' + i }, { role: 'assistant', content: '1. bash(x) -> ok' },
  ] }))
  writeJsonl(path.join(dir, 'sft.jsonl'), sft)
  writeJsonl(path.join(dir, 'agent-sft.jsonl'), agent)
  writeJsonl(path.join(dir, 'method-cards.jsonl'), [{ id: 'm1', kind: 'method', title: '修 bug', steps: [{ tool: 'bash', args: 'npm test', status: 'ok' }], evidence: ['s0'] }])
  writeJsonl(path.join(dir, 'anti-cards.jsonl'), [{ id: 'a1', kind: 'anti', title: '修 bug', failedStep: { tool: 'bash', args: 'npm test', status: 'error' }, lesson: '先看 failing test', evidence: ['s1'] }])
  const out = path.join(dir, 'distill')
  const manifest = buildDistillSet({ exportDir: dir, outDir: out, holdout: 0.3 })
  assert.ok(fs.existsSync(path.join(out, 'train.jsonl')))
  assert.ok(fs.existsSync(path.join(out, 'eval.jsonl')))
  assert.ok(fs.existsSync(path.join(out, 'manifest.json')))
  assert.equal(manifest.counts.methodCards, 1)
  assert.equal(manifest.counts.antiCards, 1)
  assert.ok(manifest.counts.train > 0)
  assert.ok(manifest.counts.eval > 0)
  const train = fs.readFileSync(path.join(out, 'train.jsonl'), 'utf8')
  assert.match(train, /方法卡|反例卡|执行步骤/)
})

test('distill: 评测污染被过滤', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-distill-'))
  writeJsonl(path.join(dir, 'sft.jsonl'), [
    { messages: [{ role: 'user', content: '评测题：只输出答案' }, { role: 'assistant', content: 'A' }] },
    { messages: [{ role: 'user', content: '正常偏好' }, { role: 'assistant', content: 'B' }] },
  ])
  const manifest = buildDistillSet({ exportDir: dir, outDir: path.join(dir, 'd'), holdout: 0.5 })
  assert.ok(manifest.rejected.evalLike >= 1)
})

test('distill: 拒绝 Claude 输出等禁止来源', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-distill-'))
  writeJsonl(path.join(dir, 'sft.jsonl'), [
    { meta: { provenance: 'claude-output' }, messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }] },
    { messages: [{ role: 'user', content: '正常' }, { role: 'assistant', content: 'ok' }] },
  ])
  const manifest = buildDistillSet({ exportDir: dir, outDir: path.join(dir, 'd'), holdout: 0.5 })
  assert.equal(manifest.rejected.forbiddenProvenance, 1)
})

import { buildPreferenceSet } from '../src/core/distill.js'

test('preference: method/anti 按任务配对', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-pref-'))
  writeJsonl(path.join(dir, 'method-cards.jsonl'), [{ id: 'm1', kind: 'method', title: '修 m0', steps: [{ tool: 'bash', args: 'test', status: 'ok' }] }])
  writeJsonl(path.join(dir, 'anti-cards.jsonl'), [{ id: 'a1', kind: 'anti', title: 'Avoid: 修 m0', failedStep: { tool: 'bash', args: 'test', status: 'error' }, lesson: '缩小范围' }])
  const result = buildPreferenceSet({ exportDir: dir, outDir: path.join(dir, 'p') })
  assert.equal(result.pairs, 1)
  const row = JSON.parse(fs.readFileSync(result.out, 'utf8').trim())
  assert.match(row.chosen, /bash\(test\)/)
  assert.match(row.rejected, /缩小范围/)
})
