import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProtocolStore } from '../src/core/protocol.js'
import { rekeyProtocols } from '../src/core/rekey.js'

function setup(secret) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'naut-rekey-')), 'p.db')
  const store = new ProtocolStore(file, { namespace: 'x', secret })
  const created = store.create({ title: '发布', body: '秘密步骤' })
  const req = store.request({ protocolId: created.id })
  store.decide(req.id, true)
  assert.equal(store.read(req.id).body, '秘密步骤')
  store.close()
  return file
}

test('轮换主密码后新密码可读、旧密码不可读', () => {
  const file = setup('old-secret')
  const result = rekeyProtocols({ file, oldSecret: 'old-secret', newSecret: 'new-secret' })
  assert.equal(result.rekeyed, 1)
  const next = new ProtocolStore(file, { namespace: 'x', secret: 'new-secret' })
  assert.match(next.get(next.list()[0].id).body, /^v2:/)
  const req = next.request({ title: '发布' })
  next.decide(req.id, true)
  assert.equal(next.read(req.id).body, '秘密步骤')
  next.close()
  const old = new ProtocolStore(file, { namespace: 'x', secret: 'old-secret' })
  const req2 = old.request({ title: '发布' })
  old.decide(req2.id, true)
  assert.throws(() => old.read(req2.id), /invalid master secret/)
  old.close()
})

test('明文库可一键加密', () => {
  const file = setup(undefined)
  const result = rekeyProtocols({ file, oldSecret: '', newSecret: 'new-secret' })
  assert.equal(result.rekeyed, 1)
  const store = new ProtocolStore(file, { namespace: 'x', secret: 'new-secret' })
  const req = store.request({ title: '发布' })
  store.decide(req.id, true)
  assert.equal(store.read(req.id).encrypted, true)
  assert.equal(store.read(req.id).body, '秘密步骤')
  store.close()
})

test('旧密码错误时拒绝轮换', () => {
  const file = setup('old-secret')
  assert.throws(() => rekeyProtocols({ file, oldSecret: 'wrong', newSecret: 'next' }), /invalid|unable/)
})
