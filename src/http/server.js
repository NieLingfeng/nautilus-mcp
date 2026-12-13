import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { SqliteStore } from '../core/sqlite-store.js'
import { buildContext } from '../adapters/context.js'
import { CollabStore } from '../core/collab.js'
import { ProtocolStore } from '../core/protocol.js'
import { Governor } from '../core/governor.js'
import { JournalStore } from '../core/journal.js'
import { evaluatePolicy } from '../core/policy.js'
import { cleanFactRecords } from '../core/safety.js'
import { PANEL_HTML } from '../web/panel.js'

const MAX_BODY = 1024 * 1024
const NS_RE = /^[A-Za-z0-9_-]{1,64}$/

function send(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createHttpServer({ dbFile, token, defaultNamespace = 'default', protocolSecret }) {
  const stores = new Map()
  const collabStores = new Map()
  const protocolStores = new Map()
  const journalStores = new Map()
  const governor = new Governor()
  const getStore = (namespace) => {
    if (!stores.has(namespace)) stores.set(namespace, new SqliteStore(dbFile, { namespace }))
    return stores.get(namespace)
  }
  const getCollab = (namespace) => {
    if (!collabStores.has(namespace)) collabStores.set(namespace, new CollabStore(dbFile.replace(/\.db$/, '') + '-collab.db', { namespace }))
    return collabStores.get(namespace)
  }
  const getProtocol = (namespace) => {
    if (!protocolStores.has(namespace)) protocolStores.set(namespace, new ProtocolStore(dbFile.replace(/\.db$/, '') + '-protocol.db', { namespace, secret: protocolSecret }))
    return protocolStores.get(namespace)
  }
  const getJournal = (namespace) => {
    if (!journalStores.has(namespace)) journalStores.set(namespace, new JournalStore(dbFile.replace(/\.db$/, '') + '-journal.db', { namespace }))
    return journalStores.get(namespace)
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (token !== undefined && token !== '') {
        const auth = String(req.headers.authorization ?? '')
        const headerToken = String(req.headers['x-nautilus-token'] ?? '')
        if (auth !== 'Bearer ' + token && headerToken !== token) return send(res, 401, { error: 'unauthorized' })
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const namespace = String(req.headers['x-nautilus-namespace'] ?? url.searchParams.get('namespace') ?? defaultNamespace)
      if (!NS_RE.test(namespace)) return send(res, 400, { error: 'invalid namespace' })
      const store = getStore(namespace)

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/panel')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return res.end(PANEL_HTML)
      }
      if (req.method === 'GET' && url.pathname === '/memory/list') {
        const q = String(url.searchParams.get('q') ?? '').trim()
        const tier = url.searchParams.get('tier') ?? undefined
        const kind = url.searchParams.get('kind') ?? undefined
        const limit = Number(url.searchParams.get('limit') ?? 50)
        let items
        if (q !== '') items = store.search(q, { includeCandidates: true, limit }).map((h) => h.record)
        else items = store.list({ tier, kind, limit })
        return send(res, 200, { namespace, count: items.length, items })
      }
      if (req.method === 'POST' && url.pathname === '/memory/export') {
        const candidates = store.list({ tier: 'verified', limit: 2000 })
        const { kept: facts, rejected } = cleanFactRecords(candidates)
        const dir = path.join(path.dirname(dbFile), 'exports', String(Date.now()))
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + (facts.length ? '\n' : ''))
        const questionOf = (f) => {
          const entity = (f.entities ?? [])[0]
          if (f.kind === 'preference') return '我的长期偏好是什么？请完整复述。'
          if (f.kind === 'fact') return entity ? `关于「${entity}」，你记得的事实是什么？` : '关于这件事，你记得的事实是什么？'
          if (f.kind === 'insight') return '这条经验/方法是什么？'
          return '这条长期笔记的内容是什么？'
        }
        const sft = facts.map((f) => ({ messages: [
          { role: 'system', content: '你是用户的个人助手。下面这些是用户要求长期记住的事实与偏好，回答时必须遵守；不确定就说不确定。' },
          { role: 'user', content: questionOf(f) },
          { role: 'assistant', content: f.text },
        ] }))
        fs.writeFileSync(path.join(dir, 'sft.jsonl'), sft.map((x) => JSON.stringify(x)).join('\n') + (sft.length ? '\n' : ''))
        const journalStore = getJournal(namespace)
        const journal = journalStore.export(dir)
        const sessions = journalStore.trajectories().map((t) => ({ session: t.session, task: t.task, ok: t.ok, failed: t.failed, steps: t.steps.length }))
        fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), facts: facts.length, sft: sft.length, ...journal, sessions }, null, 2))
        return send(res, 200, { dir, facts: facts.length, sft: sft.length, ...journal, rejected })
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { ok: true, namespaces: [...stores.keys()] })
      }
      if (req.method === 'POST' && url.pathname === '/memory/save') {
        const body = await readJson(req)
        return send(res, 200, store.save(body))
      }
      if (req.method === 'POST' && url.pathname === '/memory/recall') {
        const body = await readJson(req)
        const hits = store.search(String(body.query ?? ''), { minTier: body.minTier ?? 'verified', limit: body.limit })
        return send(res, 200, { namespace, count: hits.length, hits: hits.map((h) => ({ id: h.record.id, tier: h.record.tier, text: h.record.text, score: Number(h.score.toFixed(3)) })) })
      }
      if (req.method === 'POST' && url.pathname === '/memory/search') {
        const body = await readJson(req)
        const hits = store.search(String(body.query ?? ''), { includeCandidates: body.includeCandidates === true, limit: body.limit })
        return send(res, 200, { namespace, count: hits.length, hits: hits.map((h) => ({ id: h.record.id, tier: h.record.tier, text: h.record.text, score: Number(h.score.toFixed(3)) })) })
      }
      if (req.method === 'POST' && url.pathname === '/context') {
        const body = await readJson(req)
        return send(res, 200, { namespace, ...buildContext(store, body) })
      }
      if (req.method === 'GET' && url.pathname === '/memory/stats') {
        return send(res, 200, store.stats())
      }
      if (req.method === 'POST' && url.pathname === '/memory/verify') {
        const body = await readJson(req)
        const record = store.verify(String(body.id ?? ''), body.evidenceRefs)
        if (record === undefined) return send(res, 404, { error: 'not found' })
        return send(res, 200, record)
      }
      if (req.method === 'POST' && url.pathname === '/group/post') {
        const body = await readJson(req)
        return send(res, 200, getCollab(namespace).post(body))
      }
      if (req.method === 'GET' && url.pathname === '/group/read') {
        const room = String(url.searchParams.get('room') ?? '')
        return send(res, 200, { namespace, room, messages: getCollab(namespace).list(room, { since: Number(url.searchParams.get('since') ?? 0), limit: Number(url.searchParams.get('limit') ?? 30) }) })
      }
      if (req.method === 'POST' && url.pathname === '/plan/create') {
        const body = await readJson(req)
        return send(res, 200, getCollab(namespace).createPlan(body))
      }
      if (req.method === 'POST' && url.pathname === '/plan/vote') {
        const body = await readJson(req)
        return send(res, 200, getCollab(namespace).vote(String(body.planId ?? ''), String(body.voter ?? 'anonymous'), String(body.option ?? '')))
      }
      const planMatch = url.pathname.match(/^\/plan\/([A-Za-z0-9_-]{1,32})$/)
      if (req.method === 'GET' && planMatch !== null) {
        const plan = getCollab(namespace).getPlan(planMatch[1])
        if (plan === undefined) return send(res, 404, { error: 'not found' })
        return send(res, 200, plan)
      }
      if (req.method === 'POST' && url.pathname === '/protocol/create') {
        const body = await readJson(req)
        return send(res, 200, getProtocol(namespace).create(body))
      }
      if (req.method === 'GET' && url.pathname === '/protocol/list') {
        return send(res, 200, { namespace, protocols: getProtocol(namespace).list() })
      }
      if (req.method === 'POST' && url.pathname === '/protocol/request') {
        const body = await readJson(req)
        return send(res, 200, getProtocol(namespace).request(body))
      }
      if (req.method === 'POST' && url.pathname === '/protocol/decide') {
        const body = await readJson(req)
        return send(res, 200, getProtocol(namespace).decide(String(body.requestId ?? ''), body.approve === true, String(body.by ?? 'user')))
      }
      if (req.method === 'POST' && url.pathname === '/protocol/read') {
        const body = await readJson(req)
        return send(res, 200, getProtocol(namespace).read(String(body.requestId ?? '')))
      }
      if (req.method === 'GET' && url.pathname === '/protocol/requests') {
        return send(res, 200, { namespace, requests: getProtocol(namespace).requests() })
      }
      if (req.method === 'POST' && url.pathname === '/governor/tick') {
        const body = await readJson(req)
        return send(res, 200, governor.tick(String(body.session ?? 'default')))
      }
      if (req.method === 'GET' && url.pathname === '/governor/status') {
        return send(res, 200, governor.status(String(url.searchParams.get('session') ?? 'default')))
      }
      if (req.method === 'POST' && url.pathname === '/governor/reset') {
        const body = await readJson(req)
        governor.reset(String(body.session ?? 'default'))
        return send(res, 200, { session: String(body.session ?? 'default'), reset: true })
      }
      if (req.method === 'POST' && url.pathname === '/journal/log') {
        const body = await readJson(req)
        return send(res, 200, getJournal(namespace).log(body))
      }
      if (req.method === 'GET' && url.pathname === '/journal/list') {
        return send(res, 200, { namespace, items: getJournal(namespace).list({ session: url.searchParams.get('session') ?? undefined, limit: Number(url.searchParams.get('limit') ?? 50) }) })
      }
      if (req.method === 'POST' && url.pathname === '/journal/export') {
        return send(res, 200, getJournal(namespace).export(path.join(path.dirname(dbFile), 'exports', String(Date.now()))))
      }
      if (req.method === 'GET' && url.pathname === '/namespaces') {
        let namespaces = ['default']
        try {
          namespaces = store.db.prepare('SELECT DISTINCT namespace FROM memories').all().map((r) => r.namespace)
        } catch {}
        return send(res, 200, { namespaces })
      }
      const patchMatch = url.pathname.match(/^\/memory\/([A-Za-z0-9_-]{1,64})$/)
      if (req.method === 'PATCH' && patchMatch !== null) {
        const body = await readJson(req)
        const updated = store.update(patchMatch[1], body)
        if (updated === undefined) return send(res, 404, { error: 'not found' })
        return send(res, 200, updated)
      }
      if (req.method === 'POST' && url.pathname === '/policy/check') {
        const body = await readJson(req)
        const advice = governor.status(String(body.session ?? 'default')).advice
        return send(res, 200, evaluatePolicy({ ...body, advice }))
      }
      const deleteMatch = url.pathname.match(/^\/memory\/([A-Za-z0-9_-]{1,64})$/)
      if (req.method === 'DELETE' && deleteMatch !== null) {
        return send(res, 200, { id: deleteMatch[1], removed: store.forget(deleteMatch[1]) })
      }
      return send(res, 404, { error: 'not found' })
    } catch (error) {
      return send(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  })
  server.on('close', () => {
    for (const store of stores.values()) { try { store.close() } catch {} }
    for (const store of collabStores.values()) { try { store.close() } catch {} }
    for (const store of protocolStores.values()) { try { store.close() } catch {} }
    for (const store of journalStores.values()) { try { store.close() } catch {} }
    stores.clear(); collabStores.clear(); protocolStores.clear(); journalStores.clear()
  })
  return server
}
