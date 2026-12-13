import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CollabStore } from '../src/core/collab.js'

const fresh = (ns = 'p') => new CollabStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-collab-')), 'c.db'), { namespace: ns })

test('群聊发送与读取', () => {
  const c = fresh()
  c.post({ room: 'dev', author: 'a', text: 'hello' })
  c.post({ room: 'dev', author: 'b', text: 'world' })
  const messages = c.list('dev')
  assert.equal(messages.length, 2)
  assert.equal(messages[0].text, 'hello')
  assert.equal(messages[1].author, 'b')
  c.close()
})

test('namespace 隔离', () => {
  const a = fresh('a')
  const b = fresh('b')
  a.post({ room: 'dev', text: 'only-a' })
  assert.equal(a.list('dev').length, 1)
  assert.equal(b.list('dev').length, 0)
  a.close(); b.close()
})

test('方案投票与覆盖', () => {
  const c = fresh()
  const plan = c.createPlan({ room: 'dev', title: '选方案', options: ['A', 'B'] })
  c.vote(plan.id, 'u1', 'A')
  c.vote(plan.id, 'u2', 'A')
  assert.deepEqual(c.getPlan(plan.id).votes, { A: 2, B: 0 })
  c.vote(plan.id, 'u1', 'B')
  assert.deepEqual(c.getPlan(plan.id).votes, { A: 1, B: 1 })
  assert.throws(() => c.vote(plan.id, 'u1', 'C'))
  c.close()
})
