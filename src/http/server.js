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
import { JobQueue } from '../core/jobs.js'
import { exportMemory, exportJournal, nextExportDir } from '../core/exports.js'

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

export function createHttpServer({ dbFile, token, defaultNamespace = 'default', protocolSecret, governorOptions = {}, governorEnforce = false }) {
  const stores = new Map()
  const collabStores = new Map()
  const protocolStores = new Map()
  const journalStores = new Map()
  const governor = new Governor(governorOptions)
  const jobs = new JobQueue({ concurrency: 2 })
  const exportBase = path.dirname(dbFile)
  const journalFile = dbFile.replace(/\.db$/, '') + '-journal.db'
  const getStore = (namespace) => {
    if (!stores.has(namespace)) stores.set(namespace, new SqliteStore(dbFile, { namespace }))
    return stores.get(namespace)
  }
  const collabFile = process.env.NAUTILUS_COLLAB_DB || (dbFile.replace(/\.db$/, '') + '-collab.db')
  const getCollab = (namespace) => {
    if (!collabStores.has(namespace)) collabStores.set(namespace, new CollabStore(collabFile, { namespace }))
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
      if (req.method === 'GET' && (url.pathname === '/lora' || url.pathname === '/lora/')) {
        const loraUrl = process.env.NAUTILUS_LORA_URL || `http://127.0.0.1:${process.env.NAUTILUS_LORA_PORT || '7860'}/`
        res.writeHead(302, { location: loraUrl, 'cache-control': 'no-store' })
        return res.end()
      }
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
        const body = await readJson(req).catch(() => ({}))
        const asyncMode = body?.async === true || url.searchParams.get('async') === '1'
        if (asyncMode) return send(res, 202, jobs.enqueue('memory_export', { kind: 'memory', root: exportBase, dbFile, namespace, journalFile, dir: nextExportDir(exportBase) }))
        return send(res, 200, exportMemory({ root: exportBase, dbFile, namespace, journalFile, dir: nextExportDir(exportBase) }))
      }
      if (req.method === 'GET' && url.pathname === '/jobs') {
        return send(res, 200, { jobs: jobs.list({ limit: Number(url.searchParams.get('limit') ?? 50) }) })
      }
      const jobMatch = url.pathname.match(/^\/jobs\/(job-[A-Za-z0-9-]+)$/)
      if (req.method === 'GET' && jobMatch !== null) {
        const job = jobs.get(jobMatch[1])
        return job === undefined ? send(res, 404, { error: 'job not found' }) : send(res, 200, job)
      }
      if (governorEnforce && /^\/(memory|context|group|plan|protocol|journal|policy)(\/|$)/.test(url.pathname)) {
        const session = String(req.headers['x-nautilus-session'] ?? 'http')
        const status = governor.tick(session)
        if (status.advice === 'converge' || status.advice === 'stopped') return send(res, 429, { error: 'governor budget exceeded', ...status })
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
        const opts = { limit: Number(url.searchParams.get('limit') ?? 30) }
        if (url.searchParams.has('since')) opts.since = Number(url.searchParams.get('since'))
        if (url.searchParams.has('afterSeq')) opts.afterSeq = Number(url.searchParams.get('afterSeq'))
        if (url.searchParams.get('agent')) opts.agent = String(url.searchParams.get('agent'))
        const messages = getCollab(namespace).list(room, opts)
        return send(res, 200, { namespace, room, messages, cursor: messages.length ? messages[messages.length - 1].seq : undefined })
      }
      if (req.method === 'POST' && url.pathname === '/collab/register') {
        const body = await readJson(req)
        return send(res, 200, getCollab(namespace).registerAgent(body))
      }
      if (req.method === 'POST' && url.pathname === '/collab/wake/next') {
        const body = await readJson(req).catch(() => ({}))
        const waitMs = Math.max(0, Math.min(25000, Number(body.waitMs ?? 0) || 0))
        const deadline = Date.now() + waitMs
        let jobs = []
        do {
          jobs = getCollab(namespace).leaseWake(body)
          if (jobs.length > 0 || Date.now() >= deadline) break
          await new Promise((resolve) => setTimeout(resolve, 200))
        } while (true)
        return send(res, 200, { namespace, jobs })
      }
      if (req.method === 'POST' && url.pathname === '/collab/wake/ack') {
        const body = await readJson(req)
        return send(res, 200, getCollab(namespace).ackWake(Number(body.id), body))
      }
      if (req.method === 'GET' && url.pathname === '/collab/wake/status') {
        return send(res, 200, { namespace, ...getCollab(namespace).wakeStatus(url.searchParams.get('room') ?? undefined) })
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
        const body = await readJson(req).catch(() => ({}))
        const asyncMode = body?.async === true || url.searchParams.get('async') === '1'
        if (asyncMode) return send(res, 202, jobs.enqueue('journal_export', { kind: 'journal', root: exportBase, dbFile, namespace, journalFile, dir: nextExportDir(exportBase) }))
        return send(res, 200, exportJournal({ root: exportBase, dbFile, namespace, journalFile, dir: nextExportDir(exportBase) }))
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
