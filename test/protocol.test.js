import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProtocolStore } from '../src/core/protocol.js'

const fresh = (ns = 'p') => new ProtocolStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-')), 'p.db'), { namespace: ns })

test('协议列表不含正文，读取需要审批', () => {
  const p = fresh()
  const created = p.create({ title: '发布流程', body: '秘密步骤', keys: ['发布'] })
  const list = p.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].title, '发布流程')
  assert.equal(list[0].body, undefined)
  const req = p.request({ protocolId: created.id, requester: 'a', purpose: '部署' })
  assert.equal(req.status, 'pending')
  assert.throws(() => p.read(req.id), /not approved/)
  p.decide(req.id, true, 'user')
  const body = p.read(req.id)
  assert.equal(body.body, '秘密步骤')
  const audit = p.requests()
  assert.equal(audit[0].status, 'approved')
  p.close()
})

test('拒绝后不能读', () => {
  const p = fresh()
  const created = p.create({ title: 'x', body: 'y' })
  const req = p.request({ protocolId: created.id })
  p.decide(req.id, false, 'user')
  assert.throws(() => p.read(req.id), /not approved/)
  p.close()
})

test('namespace 隔离', () => {
  const a = fresh('a')
  const b = fresh('b')
  a.create({ title: 'x', body: 'y' })
  assert.equal(a.list().length, 1)
  assert.equal(b.list().length, 0)
  a.close(); b.close()
})

test('协议正文加密：正确/错误/缺失主密码', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-'))
  const file = path.join(dir, 'p.db')
  const a = new ProtocolStore(file, { namespace: 'x', secret: 'hunter2' })
  const created = a.create({ title: '发布', body: '秘密步骤' })
  assert.equal(created.encrypted, true)
  const req = a.request({ protocolId: created.id })
  a.decide(req.id, true)
  assert.equal(a.read(req.id).body, '秘密步骤')
  a.close()
  const wrong = new ProtocolStore(file, { namespace: 'x', secret: 'wrong' })
  const r2 = wrong.request({ protocolId: created.id })
  wrong.decide(r2.id, true)
  assert.throws(() => wrong.read(r2.id), /invalid master secret/)
  wrong.close()
  const none = new ProtocolStore(file, { namespace: 'x' })
  const r3 = none.request({ protocolId: created.id })
  none.decide(r3.id, true)
  assert.throws(() => none.read(r3.id), /master secret required/)
  none.close()
})
