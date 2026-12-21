import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomBytes, scryptSync, createCipheriv } from 'node:crypto'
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

test('v2 加密：AAD 绑定条目，拼接密文会被拒绝', () => {
  const p = new ProtocolStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-')), 'p.db'), { namespace: 'p', secret: 's' })
  const a = p.create({ title: 'a', body: 'secret-a' })
  const b = p.create({ title: 'b', body: 'secret-b' })
  const rawA = p.db.prepare('SELECT body FROM protocols WHERE id = ?').get(a.id)
  const rawB = p.db.prepare('SELECT body FROM protocols WHERE id = ?').get(b.id)
  assert.match(rawA.body, /^v2:/)
  const req = p.request({ protocolId: a.id }); p.decide(req.id, true)
  assert.equal(p.read(req.id).body, 'secret-a')
  p.db.prepare('UPDATE protocols SET body = ? WHERE id = ?').run(rawB.body, a.id)
  assert.throws(() => p.read(req.id), /invalid master secret/)
  p.close()
})

test('v2 加密：跨 namespace 拼接会被拒绝', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-'))
  const file = path.join(dir, 'p.db')
  const a = new ProtocolStore(file, { namespace: 'a', secret: 's' })
  const b = new ProtocolStore(file, { namespace: 'b', secret: 's' })
  const pa = a.create({ title: 'same', body: 'secret-a' })
  const pb = b.create({ title: 'same', body: 'secret-b' })
  const req = a.request({ protocolId: pa.id }); a.decide(req.id, true)
  const bodyB = b.get(pb.id).body
  a.db.prepare('UPDATE protocols SET body = ? WHERE id = ?').run(bodyB, pa.id)
  assert.throws(() => a.read(req.id), /invalid master secret/)
  a.close(); b.close()
})

test('legacy v1 密文仍可只读解密', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-proto-'))
  const file = path.join(dir, 'p.db')
  const p = new ProtocolStore(file, { namespace: 'p', secret: 's' })
  const salt = p.db.prepare("SELECT value FROM protocol_meta WHERE key = 'salt'").get().value
  const baseKey = scryptSync('s', Buffer.from(salt, 'hex'), 32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', baseKey, iv)
  const ciphertext = Buffer.concat([cipher.update('legacy-body', 'utf8'), cipher.final()])
  const body = [iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.')
  p.db.prepare('INSERT INTO protocols (id, namespace, title, body, keys, encrypted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('legacy1', 'p', 'legacy', body, '[]', 1, Date.now(), Date.now())
  const req = p.request({ protocolId: 'legacy1' }); p.decide(req.id, true)
  assert.equal(p.read(req.id).body, 'legacy-body')
  p.close()
})
