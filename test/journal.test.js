import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JournalStore } from '../src/core/journal.js'

const fresh = (ns = 'p') => new JournalStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-journal-')), 'j.db'), { namespace: ns })

test('记录与按 session 查询', () => {
  const j = fresh()
  j.log({ session: 's1', task: '修 bug', tool: 'bash', args: 'npm test', status: 'ok', quality: 'good' })
  j.log({ session: 's2', tool: 'edit', args: 'a.js', status: 'ok' })
  assert.equal(j.list({ session: 's1' }).length, 1)
  assert.equal(j.list().length, 2)
  j.close()
})

test('轨迹导出：ok 会话生成 agent-sft', () => {
  const j = fresh()
  j.log({ session: 's1', task: '修 bug', tool: 'bash', args: 'npm test', status: 'ok', quality: 'good' })
  j.log({ session: 's1', tool: 'edit', args: 'a.js', status: 'ok' })
  j.log({ session: 's2', task: '坏任务', tool: 'bash', args: 'fail', status: 'error', quality: 'bad' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-export-'))
  const result = j.export(dir)
  assert.equal(result.trajectories, 2)
  assert.equal(result.agentSft, 1)
  assert.ok(fs.existsSync(path.join(dir, 'trajectories.jsonl')))
  assert.ok(fs.existsSync(path.join(dir, 'agent-sft.jsonl')))
  assert.ok(fs.existsSync(path.join(dir, 'method-cards.jsonl')))
  assert.ok(fs.existsSync(path.join(dir, 'anti-cards.jsonl')))
  assert.equal(result.methodCards, 1)
  assert.equal(result.antiCards, 1)
  j.close()
})

test('namespace 隔离', () => {
  const a = fresh('a'); const b = fresh('b')
  a.log({ tool: 'x', status: 'ok' })
  assert.equal(a.list().length, 1)
  assert.equal(b.list().length, 0)
  a.close(); b.close()
})

test('先失败后成功的 session 仍算成功轨迹', () => {
  const j = fresh()
  j.log({ session: 'recover', task: '修 bug', tool: 'bash', args: 'test', status: 'error', error: 'fail' })
  j.log({ session: 'recover', task: '修 bug', tool: 'edit', args: 'a.js', status: 'ok' })
  j.log({ session: 'recover', task: '修 bug', tool: 'bash', args: 'test', status: 'ok' })
  const traj = j.trajectories()[0]
  assert.equal(traj.ok, true)
  assert.equal(traj.failed, true)
  j.close()
})

test('恢复 session 同时生成 method card 和 anti card', () => {
  const j = fresh()
  j.log({ session: 'r1', task: '修 m0', tool: 'bash', args: 'test', status: 'error', error: 'fail', lesson: '先看失败名' })
  j.log({ session: 'r1', task: '修 m0', tool: 'edit', args: 'm0.js', status: 'ok' })
  j.log({ session: 'r1', task: '修 m0', tool: 'bash', args: 'test', status: 'ok' })
  const { methods, antis } = j.cards()
  assert.equal(methods.length, 1)
  assert.equal(methods[0].cardAuthor, 'template')
  assert.equal(antis.length, 1)
  assert.equal(methods[0].steps.length, 2)
  assert.equal(antis[0].lesson, '先看失败名')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-recover-'))
  const result = j.export(dir)
  assert.equal(result.agentSft, 1)
  assert.equal(result.methodCards, 1)
  assert.equal(result.antiCards, 1)
  j.close()
})
