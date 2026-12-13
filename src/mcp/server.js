import readline from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from '../core/store.js'
import { SqliteStore } from '../core/sqlite-store.js'
import { buildContext } from '../adapters/context.js'
import { CollabStore } from '../core/collab.js'
import { ProtocolStore } from '../core/protocol.js'
import { Governor } from '../core/governor.js'
import { JournalStore } from '../core/journal.js'
import { evaluatePolicy } from '../core/policy.js'
import { cleanFactRecords } from '../core/safety.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const SERVER_INFO = { name: 'nautilus-mcp', version: pkg.version }
const PROTOCOL = '2025-06-18'

const TOOLS = [
  { name: 'policy_check', description: '跨框架策略：测试通过/预算超限/到达期望步数即停；返回 delegate。', inputSchema: { type: 'object', properties: { session: { type: 'string' }, tool: { type: 'string' }, result: { type: 'string' }, task: { type: 'string' }, modules: { type: 'number' }, hasRules: { type: 'boolean' }, steps: { type: 'number' }, expectedSteps: { type: 'number' } } } },
  { name: 'journal_log', description: '记录一次工具决策：task/tool/args/status/ms/quality/observation/error/lesson/tags。', inputSchema: { type: 'object', properties: { session: { type: 'string' }, task: { type: 'string' }, tool: { type: 'string' }, args: { type: 'string' }, status: { type: 'string' }, ms: { type: 'number' }, quality: { type: 'string' }, observation: { type: 'string' }, error: { type: 'string' }, lesson: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['tool'] } },
  { name: 'journal_list', description: '列出决策日志（可按 session 过滤）。', inputSchema: { type: 'object', properties: { session: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'journal_export', description: '导出 trajectories/agent-sft/method-cards/anti-cards 到 <root>/exports/<ts>/。', inputSchema: { type: 'object', properties: {} } },
  { name: 'governor_tick', description: '任务治理：每次工具调用后 tick；返回 calls/elapsed/是否超预算与 advice。', inputSchema: { type: 'object', properties: { session: { type: 'string' } } } },
  { name: 'governor_status', description: '查看某会话的预算状态。', inputSchema: { type: 'object', properties: { session: { type: 'string' } } } },
  { name: 'governor_reset', description: '重置某会话的预算。', inputSchema: { type: 'object', properties: { session: { type: 'string' } } } },
  { name: 'protocol_create', description: '创建受保护协议（只返回标题，正文需要审批后读取）。', inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } } }, required: ['title', 'body'] } },
  { name: 'protocol_list', description: '列出受保护协议的标题与关键词（不含正文）。', inputSchema: { type: 'object', properties: {} } },
  { name: 'protocol_request', description: '申请读取某个受保护协议，返回 pending 请求 id。', inputSchema: { type: 'object', properties: { protocolId: { type: 'string' }, title: { type: 'string' }, requester: { type: 'string' }, purpose: { type: 'string' } } } },
  { name: 'protocol_decide', description: '批准/拒绝读取请求（approve=true/false）。', inputSchema: { type: 'object', properties: { requestId: { type: 'string' }, approve: { type: 'boolean' }, by: { type: 'string' } }, required: ['requestId', 'approve'] } },
  { name: 'protocol_read', description: '读取已批准请求的协议正文；未批准会报错。', inputSchema: { type: 'object', properties: { requestId: { type: 'string' } }, required: ['requestId'] } },
  { name: 'protocol_requests', description: '审计：列出协议读取请求与状态。', inputSchema: { type: 'object', properties: {} } },
  { name: 'group_post', description: '往群聊房间发一条消息（跨框架协作）。', inputSchema: { type: 'object', properties: { room: { type: 'string' }, author: { type: 'string' }, kind: { type: 'string' }, text: { type: 'string' }, evidence: { type: 'string' } }, required: ['room', 'text'] } },
  { name: 'group_read', description: '读群聊房间消息（since 时间戳、limit）。', inputSchema: { type: 'object', properties: { room: { type: 'string' }, since: { type: 'number' }, limit: { type: 'number' } }, required: ['room'] } },
  { name: 'plan_create', description: '创建任务方案投票（至少两个选项）。', inputSchema: { type: 'object', properties: { room: { type: 'string' }, title: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['title', 'options'] } },
  { name: 'plan_vote', description: '给方案投票（同一 voter 覆盖旧票）。', inputSchema: { type: 'object', properties: { planId: { type: 'string' }, voter: { type: 'string' }, option: { type: 'string' } }, required: ['planId', 'voter', 'option'] } },
  { name: 'plan_read', description: '读方案与票数。', inputSchema: { type: 'object', properties: { planId: { type: 'string' } }, required: ['planId'] } },
  {
    name: 'memory_context',
    description: '返回可直接拼进 system prompt 的 verified 记忆块（用于 rules/自动注入）；query 为空时取最近 verified。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, maxChars: { type: 'number' }, limit: { type: 'number' }, minTier: { type: 'string', enum: ['candidate', 'corroborated', 'verified'] } },
    },
  },
  {
    name: 'memory_save',
    description: '保存一条跨会话记忆。source=user 或 verified=true 记为 verified；guess/inference 记为 candidate（默认不注入）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '记忆正文' },
        kind: { type: 'string', description: 'fact/preference/note/insight' },
        tags: { type: 'array', items: { type: 'string' } },
        entities: { type: 'array', items: { type: 'string' } },
        confidence: { type: 'number' },
        source: { type: 'string', enum: ['user', 'observation', 'inference', 'guess'] },
        verified: { type: 'boolean' },
        evidenceRefs: { type: 'array', items: { type: 'string' } },
      },
      required: ['text'],
    },
  },
  {
    name: 'memory_recall',
    description: '按关键词召回 verified 记忆（默认只返回 verified；项目规则/个人偏好优先）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
        minTier: { type: 'string', enum: ['candidate', 'corroborated', 'verified'] },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_search',
    description: '搜索记忆；includeCandidates=true 时连候选（未验证猜测）一起返回，但会标注 tier。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
        includeCandidates: { type: 'boolean' },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_stats',
    description: '记忆库统计：总数、按 tier、按 kind。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'memory_verify',
    description: '把一条 candidate 记忆升级为 verified（必须提供 evidenceRefs，例如 journal:12 或用户原话）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, evidenceRefs: { type: 'array', items: { type: 'string' } } },
      required: ['id', 'evidenceRefs'],
    },
  },
  {
    name: 'memory_forget',
    description: '删除一条记忆（按 id）。',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'memory_export',
    description: '一次导出同一目录：facts/sft/trajectories/agent-sft/method-cards/anti-cards。',
    inputSchema: { type: 'object', properties: {} },
  },
]

function questionOf(fact) {
  const entity = (fact.entities ?? [])[0]
  if (fact.kind === 'preference') return '我的长期偏好是什么？请完整复述。'
  if (fact.kind === 'fact') return entity ? `关于「${entity}」，你记得的事实是什么？` : '关于这件事，你记得的事实是什么？'
  if (fact.kind === 'insight') return '这条经验/方法是什么？'
  return '这条长期笔记的内容是什么？'
}

export function createServer({ root, dbFile, namespace = 'default', protocolSecret }) {
  const store = dbFile !== undefined ? new SqliteStore(dbFile, { namespace }) : new MemoryStore(root)
  const collab = new CollabStore(dbFile ?? path.join(root, 'collab.db'), { namespace })
  const protocol = new ProtocolStore(dbFile ?? path.join(root, 'protocol.db'), { namespace, secret: protocolSecret })
  const governor = new Governor()
  const journal = new JournalStore(dbFile ?? path.join(root, 'journal.db'), { namespace })
  const tools = {
    memory_save(args) {
      const result = store.save({ ...args, text: String(args?.text ?? '') })
      return { duplicate: result.duplicate, record: result.record }
    },
    memory_recall(args) {
      const hits = store.search(String(args?.query ?? ''), { minTier: args?.minTier ?? 'verified', limit: args?.limit })
      return { query: args?.query, count: hits.length, hits: hits.map((h) => ({ id: h.record.id, tier: h.record.tier, text: h.record.text, score: Number(h.score.toFixed(3)) })) }
    },
    memory_search(args) {
      const hits = store.search(String(args?.query ?? ''), { includeCandidates: args?.includeCandidates === true, limit: args?.limit })
      return { query: args?.query, count: hits.length, hits: hits.map((h) => ({ id: h.record.id, tier: h.record.tier, text: h.record.text, score: Number(h.score.toFixed(3)) })) }
    },
    memory_stats() { return store.stats() },
    memory_context(args) { return buildContext(store, args ?? {}) },
    group_post(args) { return collab.post(args ?? {}) },
    group_read(args) { return collab.list(String(args?.room ?? ''), args ?? {}) },
    plan_create(args) { return collab.createPlan(args ?? {}) },
    plan_vote(args) { return collab.vote(String(args?.planId ?? ''), String(args?.voter ?? 'anonymous'), String(args?.option ?? '')) },
    plan_read(args) { return collab.getPlan(String(args?.planId ?? '')) },
    protocol_create(args) { return protocol.create(args ?? {}) },
    protocol_list() { return protocol.list() },
    protocol_request(args) { return protocol.request(args ?? {}) },
    protocol_decide(args) { return protocol.decide(String(args?.requestId ?? ''), args?.approve === true, String(args?.by ?? 'user')) },
    protocol_read(args) { return protocol.read(String(args?.requestId ?? '')) },
    protocol_requests() { return protocol.requests() },
    governor_tick(args) { return governor.tick(String(args?.session ?? 'default')) },
    governor_status(args) { return governor.status(String(args?.session ?? 'default')) },
    governor_reset(args) { governor.reset(String(args?.session ?? 'default')); return { session: String(args?.session ?? 'default'), reset: true } },
    journal_log(args) { return journal.log(args ?? {}) },
    policy_check(args) {
      const advice = governor.status(String(args?.session ?? 'default')).advice
      return evaluatePolicy({ ...(args ?? {}), advice })
    },

    journal_list(args) { return journal.list(args ?? {}) },
    journal_export() { return journal.export(path.join(root, 'exports', String(Date.now()))) },



    memory_verify(args) {
      const record = store.verify(String(args?.id ?? ''), args?.evidenceRefs)
      if (record === undefined) throw new Error('record not found')
      return { id: record.id, tier: record.tier, text: record.text }
    },
    memory_forget(args) { return { id: args?.id, removed: store.forget(String(args?.id ?? '')) } },
    memory_export() {
      const dir = path.join(root, 'exports', String(Date.now()))
      const candidates = store.list({ tier: 'verified', limit: 2000 })
      const { kept: facts, rejected } = cleanFactRecords(candidates)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'facts.jsonl'), facts.map((f) => JSON.stringify(f)).join('\n') + (facts.length ? '\n' : ''))
      const sft = facts.map((f) => ({
        messages: [
          { role: 'system', content: '你是用户的个人助手。下面这些是用户要求长期记住的事实与偏好，回答时必须遵守；不确定就说不确定。' },
          { role: 'user', content: questionOf(f) },
          { role: 'assistant', content: f.text },
        ],
      }))
      fs.writeFileSync(path.join(dir, 'sft.jsonl'), sft.map((x) => JSON.stringify(x)).join('\n') + (sft.length ? '\n' : ''))
      const decisionData = journal.export(dir)
      const sessions = journal.trajectories().map((t) => ({ session: t.session, task: t.task, ok: t.ok, failed: t.failed, steps: t.steps.length }))
      fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), facts: facts.length, sft: sft.length, ...decisionData, sessions }, null, 2))
      return { dir, facts: facts.length, sft: sft.length, ...decisionData, rejected }
    },
  }
  return { store, tools }
}

function send(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n')
}

export function startServer({ root, dbFile, namespace, protocolSecret }) {
  const { store, tools } = createServer({ root, dbFile, namespace, protocolSecret })
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const text = line.trim()
    if (text === '') return
    let msg
    try { msg = JSON.parse(text) } catch { return }
    const id = msg.id
    const isNotification = id === undefined
    const reply = (result) => { if (!isNotification) send({ jsonrpc: '2.0', id, result }) }
    const fail = (code, message) => { if (!isNotification) send({ jsonrpc: '2.0', id, error: { code, message } }) }
    try {
      switch (msg.method) {
        case 'initialize':
          reply({
            protocolVersion: msg.params?.protocolVersion ?? PROTOCOL,
            capabilities: { tools: {}, resources: {} },
            serverInfo: SERVER_INFO,
            instructions: '跨会话记忆：先用 memory_recall 查相关规则/偏好；保存事实时用 memory_save 并标 source。未验证猜测默认不注入。',
          })
          break
        case 'notifications/initialized':
        case 'notifications/cancelled':
          break
        case 'ping':
          reply({})
          break
        case 'tools/list':
          reply({ tools: TOOLS })
          break
        case 'tools/call': {
          const name = msg.params?.name
          const args = msg.params?.arguments ?? {}
          const fn = tools[name]
          if (fn === undefined) { fail(-32602, 'unknown tool: ' + name); break }
          const result = fn(args)
          reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
          break
        }
        case 'resources/list': {
          const items = store.list({ tier: 'verified', limit: 100 }).filter((r) => r.layer === 'semantic')
          reply({ resources: items.map((r) => ({ uri: 'nautilus://memory/' + r.id, name: 'memory-' + r.id, description: String(r.text).slice(0, 120), mimeType: 'text/plain' })) })
          break
        }
        case 'resources/read': {
          const uri = String(msg.params?.uri ?? '')
          const id = uri.startsWith('nautilus://memory/') ? uri.slice('nautilus://memory/'.length) : ''
          const record = id === '' ? undefined : store.get(id)
          if (record === undefined || record.tier !== 'verified') { fail(-32602, 'resource not found'); break }
          reply({ contents: [{ uri, mimeType: 'text/plain', text: record.text }] })
          break
        }
        case 'prompts/list':
          reply({ prompts: [] })
          break
        default:
          fail(-32601, 'method not found: ' + msg.method)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (isNotification) { process.stderr.write('[nautilus-mcp] ' + message + '\n'); return }
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true } })
    }
  })
  return rl
}
