import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHttpServer } from '../src/http/server.js'

async function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-http-'))
  const server = createHttpServer({ dbFile: path.join(dir, 'db.sqlite'), token: options.token, defaultNamespace: 'default', protocolSecret: options.protocolSecret })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  return { server, base, close: () => new Promise((resolve) => server.close(resolve)) }
}

const json = async (res) => ({ status: res.status, body: await res.json() })

test('HTTP：保存/召回/namespace 隔离', async () => {
  const s = await start()
  try {
    const save = await json(await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nautilus-namespace': 'proj-a' }, body: JSON.stringify({ text: '端口是 40', source: 'user' }) }))
    assert.equal(save.status, 200)
    assert.equal(save.body.record.tier, 'verified')
    const hitA = await json(await fetch(s.base + '/memory/recall', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nautilus-namespace': 'proj-a' }, body: JSON.stringify({ query: '端口' }) }))
    assert.equal(hitA.body.count, 1)
    const hitB = await json(await fetch(s.base + '/memory/recall', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nautilus-namespace': 'proj-b' }, body: JSON.stringify({ query: '端口' }) }))
    assert.equal(hitB.body.count, 0)
  } finally { await s.close() }
})

test('HTTP：verify / delete', async () => {
  const s = await start()
  try {
    const save = await json(await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '候选事实', source: 'guess' }) }))
    const id = save.body.record.id
    const verify = await json(await fetch(s.base + '/memory/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, evidenceRefs: ['journal:1'] }) }))
    assert.equal(verify.body.tier, 'verified')
    const del = await json(await fetch(s.base + '/memory/' + id, { method: 'DELETE' }))
    assert.equal(del.body.removed, true)
  } finally { await s.close() }
})

test('HTTP：token 鉴权', async () => {
  const s = await start({ token: 'secret' })
  try {
    const noAuth = await fetch(s.base + '/memory/stats')
    assert.equal(noAuth.status, 401)
    const ok = await fetch(s.base + '/memory/stats', { headers: { authorization: 'Bearer secret' } })
    assert.equal(ok.status, 200)
  } finally { await s.close() }
})

test('HTTP：/context 返回记忆块', async () => {
  const s = await start()
  try {
    await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '项目规则：用 [NAUT] 前缀', source: 'user' }) })
    const res = await json(await fetch(s.base + '/context', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '规则' }) }))
    assert.equal(res.status, 200)
    assert.match(res.body.text, /\[NAUT\]/)
  } finally { await s.close() }
})

test('HTTP：群聊与方案投票', async () => {
  const s = await start()
  try {
    await fetch(s.base + '/group/post', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room: 'dev', author: 'a', text: 'hello' }) })
    const read = await json(await fetch(s.base + '/group/read?room=dev'))
    assert.equal(read.body.messages.length, 1)
    const plan = await json(await fetch(s.base + '/plan/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room: 'dev', title: '选', options: ['A', 'B'] }) }))
    await fetch(s.base + '/plan/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planId: plan.body.id, voter: 'u1', option: 'A' }) })
    const got = await json(await fetch(s.base + '/plan/' + plan.body.id))
    assert.equal(got.body.votes.A, 1)
  } finally { await s.close() }
})

test('HTTP：受保护协议审批', async () => {
  const s = await start()
  try {
    const created = await json(await fetch(s.base + '/protocol/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '发布流程', body: '秘密步骤' }) }))
    const id = created.body.id
    const list = await json(await fetch(s.base + '/protocol/list'))
    assert.equal(list.body.protocols.length, 1)
    const req = await json(await fetch(s.base + '/protocol/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ protocolId: id, requester: 'a', purpose: '部署' }) }))
    const denied = await json(await fetch(s.base + '/protocol/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id }) }))
    assert.equal(denied.status, 400)
    await fetch(s.base + '/protocol/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id, approve: true, by: 'user' }) })
    const read = await json(await fetch(s.base + '/protocol/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id }) }))
    assert.equal(read.body.body, '秘密步骤')
  } finally { await s.close() }
})

test('HTTP：governor tick/status/reset', async () => {
  const s = await start()
  try {
    for (let i = 0; i < 3; i++) await fetch(s.base + '/governor/tick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: 'x' }) })
    const status = await json(await fetch(s.base + '/governor/status?session=x'))
    assert.equal(status.body.calls, 3)
    await fetch(s.base + '/governor/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: 'x' }) })
    const after = await json(await fetch(s.base + '/governor/status?session=x'))
    assert.equal(after.body.calls, 0)
  } finally { await s.close() }
})

test('HTTP：Web 面板与记忆列表', async () => {
  const s = await start()
  try {
    const page = await fetch(s.base + '/')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Nautilus/)
    await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '面板可见的记忆', source: 'user' }) })
    const list = await json(await fetch(s.base + '/memory/list?limit=5'))
    assert.equal(list.body.count, 1)
    const verified = await json(await fetch(s.base + '/memory/list?tier=verified&limit=5'))
    assert.equal(verified.body.count, 1)
  } finally { await s.close() }
})

test('HTTP：搜索、删除、导出训练集', async () => {
  const s = await start()
  try {
    await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '项目规则：错误前缀 [NAUT]', source: 'user' }) })
    const search = await json(await fetch(s.base + '/memory/list?q=' + encodeURIComponent('错误前缀')))
    assert.equal(search.body.count, 1)
    const exportRes = await json(await fetch(s.base + '/memory/export', { method: 'POST' }))
    assert.ok(exportRes.body.facts >= 1)
    assert.ok(fs.existsSync(exportRes.body.dir + '/facts.jsonl'))
    assert.ok(fs.existsSync(exportRes.body.dir + '/sft.jsonl'))
    const id = search.body.items[0].id
    const del = await json(await fetch(s.base + '/memory/' + id, { method: 'DELETE' }))
    assert.equal(del.body.removed, true)
  } finally { await s.close() }
})

test('HTTP：决策日志与轨迹导出', async () => {
  const s = await start()
  try {
    await fetch(s.base + '/journal/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: 's1', task: '修 bug', tool: 'bash', args: 'npm test', status: 'ok', quality: 'good' }) })
    const list = await json(await fetch(s.base + '/journal/list?session=s1'))
    assert.equal(list.body.items.length, 1)
    const exportRes = await json(await fetch(s.base + '/memory/export', { method: 'POST' }))
    assert.ok(exportRes.body.trajectories >= 1)
    assert.ok(fs.existsSync(exportRes.body.dir + '/trajectories.jsonl'))
    assert.ok(fs.existsSync(exportRes.body.dir + '/agent-sft.jsonl'))
  } finally { await s.close() }
})

test('HTTP：PATCH 记忆与 namespaces 列表', async () => {
  const s = await start()
  try {
    const save = await json(await fetch(s.base + '/memory/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '旧正文', source: 'user' }) }))
    const patched = await json(await fetch(s.base + '/memory/' + save.body.record.id, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '新正文' }) }))
    assert.equal(patched.body.text, '新正文')
    const ns = await json(await fetch(s.base + '/namespaces'))
    assert.ok(ns.body.namespaces.includes('default'))
  } finally { await s.close() }
})

test('HTTP：加密协议需要主密码', async () => {
  const s = await start({ protocolSecret: 'hunter2' })
  try {
    const created = await json(await fetch(s.base + '/protocol/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '发布', body: '秘密步骤' }) }))
    assert.equal(created.body.encrypted, true)
    const req = await json(await fetch(s.base + '/protocol/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ protocolId: created.body.id }) }))
    await fetch(s.base + '/protocol/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id, approve: true }) })
    const read = await json(await fetch(s.base + '/protocol/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id }) }))
    assert.equal(read.body.body, '秘密步骤')
  } finally { await s.close() }
  const wrong = await start({ protocolSecret: 'wrong' })
  try {
    const req = await json(await fetch(wrong.base + '/protocol/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '发布' }) }))
    await fetch(wrong.base + '/protocol/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id, approve: true }) })
    const read = await json(await fetch(wrong.base + '/protocol/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: req.body.id }) }))
    assert.equal(read.status, 400)
  } finally { await wrong.close() }
})

test('HTTP：policy check', async () => {
  const s = await start()
  try {
    const stop = await json(await fetch(s.base + '/policy/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ result: '# fail 0' }) }))
    assert.equal(stop.body.stop, true)
    const delegate = await json(await fetch(s.base + '/policy/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hasRules: true, modules: 12, task: '大规模并行' }) }))
    assert.equal(delegate.body.delegate, true)
  } finally { await s.close() }
})
