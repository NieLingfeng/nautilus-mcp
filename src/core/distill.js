import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isEvalLike, hasSecret } from './safety.js'

const FORBIDDEN_PROVENANCE = new Set(['claude-output', 'anthropic-output', 'teacher:claude'])
function forbidden(record) { return FORBIDDEN_PROVENANCE.has(String(record?.meta?.provenance ?? record?.provenance ?? '')) }

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
}

function hash(value) {
  return createHash('sha1').update(String(value)).digest('hex')
}

function isHoldout(key, ratio) {
  return parseInt(hash(key).slice(0, 8), 16) % 10000 < ratio * 10000
}

function messageText(record) {
  return (record.messages ?? []).map((m) => String(m.content ?? '')).join('\n')
}

function dedupe(records) {
  const seen = new Set()
  const out = []
  for (const record of records) {
    const key = hash(messageText(record))
    if (seen.has(key)) continue
    seen.add(key)
    out.push(record)
  }
  return out
}

function cardToSft(card) {
  if (card.kind === 'method') {
    const steps = (card.steps ?? []).map((s, i) => `${i + 1}. ${s.tool}(${s.args}) -> ${s.status}`).join('\n')
    return {
      meta: { kind: 'method-card', id: card.id, evidence: card.evidence ?? [] },
      messages: [
        { role: 'system', content: '你是个人编码助手。下面是一条可复用的方法卡，回答时按步骤执行；不确定就说不确定。' },
        { role: 'user', content: `任务：${card.title}\n请给出可复用的执行步骤。` },
        { role: 'assistant', content: steps },
      ],
    }
  }
  const step = card.failedStep ?? {}
  const lesson = card.lesson || `avoid ${step.tool}(${step.args}) -> ${step.status}`
  return {
    meta: { kind: 'anti-card', id: card.id, evidence: card.evidence ?? [] },
    messages: [
      { role: 'system', content: '你是个人编码助手。下面是一条反例卡，回答时必须提醒避开这个坑。' },
      { role: 'user', content: `任务：${card.title}\n有哪些已知的坑？` },
      { role: 'assistant', content: `避免 ${step.tool}(${step.args}) -> ${step.status}。${lesson}` },
    ],
  }
}

export function buildDistillSet({ exportDir, outDir, holdout = 0.15 }) {
  const sft = readJsonl(path.join(exportDir, 'sft.jsonl'))
  const agent = readJsonl(path.join(exportDir, 'agent-sft.jsonl'))
  const methods = readJsonl(path.join(exportDir, 'method-cards.jsonl'))
  const antis = readJsonl(path.join(exportDir, 'anti-cards.jsonl'))

  const rejected = { evalLike: 0, secret: 0, forbiddenProvenance: 0 }
  const cleanMemory = sft.filter((r) => {
    if (forbidden(r)) { rejected.forbiddenProvenance++; return false }
    const blob = messageText(r)
    if (isEvalLike(blob)) { rejected.evalLike++; return false }
    if (hasSecret(blob)) { rejected.secret++; return false }
    return true
  })
  const cleanAgent = agent.filter((r) => {
    if (forbidden(r)) { rejected.forbiddenProvenance++; return false }
    const blob = messageText(r)
    if (isEvalLike(blob)) { rejected.evalLike++; return false }
    if (hasSecret(blob)) { rejected.secret++; return false }
    return true
  })

  const memoryTrain = []
  const memoryEval = []
  for (const record of cleanMemory) {
    const key = record.messages?.find((m) => m.role === 'user')?.content ?? messageText(record)
    ;(isHoldout(key, holdout) ? memoryEval : memoryTrain).push(record)
  }

  const agentTrain = []
  const agentEval = []
  for (const record of cleanAgent) {
    const key = record.session ?? messageText(record)
    ;(isHoldout(key, holdout) ? agentEval : agentTrain).push(record)
  }

  const holdoutSessions = new Set(agentEval.map((r) => r.session))
  const cardTrain = []
  const cardEval = []
  for (const card of methods) {
    const record = cardToSft(card)
    const evidence = card.evidence ?? []
    const inEval = evidence.length > 0 && evidence.every((s) => holdoutSessions.has(s))
    ;(inEval ? cardEval : cardTrain).push(record)
  }
  for (const card of antis) {
    const record = cardToSft(card)
    const evidence = card.evidence ?? []
    const inEval = evidence.length > 0 && evidence.every((s) => holdoutSessions.has(s))
    ;(inEval ? cardEval : cardTrain).push(record)
  }

  const train = dedupe([...memoryTrain, ...agentTrain, ...cardTrain])
  const evalSet = dedupe([...memoryEval, ...agentEval, ...cardEval])
  fs.mkdirSync(outDir, { recursive: true })
  const write = (name, rows) => fs.writeFileSync(path.join(outDir, name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''))
  write('train.jsonl', train)
  write('eval.jsonl', evalSet)
  const manifest = {
    version: 1,
    exportDir,
    outDir,
    holdout,
    counts: {
      train: train.length,
      eval: evalSet.length,
      memoryTrain: memoryTrain.length,
      memoryEval: memoryEval.length,
      agentTrain: agentTrain.length,
      agentEval: agentEval.length,
      methodCards: methods.length,
      antiCards: antis.length,
      cardTrain: cardTrain.length,
      cardEval: cardEval.length,
    },
    rejected,
    estimatedTrainTokens: train.reduce((n, r) => n + Math.ceil(messageText(r).length / 2), 0),
    createdAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}


export function buildPreferenceSet({ exportDir, outDir }) {
  const methods = readJsonl(path.join(exportDir, 'method-cards.jsonl'))
  const antis = readJsonl(path.join(exportDir, 'anti-cards.jsonl'))
  const antiByTask = new Map()
  for (const card of antis) {
    const key = String(card.title ?? '').replace(/^Avoid:\s*/i, '').trim().toLowerCase()
    if (!antiByTask.has(key)) antiByTask.set(key, [])
    antiByTask.get(key).push(card)
  }
  const pairs = []
  for (const method of methods) {
    const key = String(method.title ?? '').trim().toLowerCase()
    const anti = antiByTask.get(key)
    if (!anti || anti.length === 0) continue
    const chosen = (method.steps ?? []).map((s, i) => `${i + 1}. ${s.tool}(${s.args}) -> ${s.status}`).join('\n')
    for (const card of anti) {
      const step = card.failedStep ?? {}
      const rejected = `Avoid ${step.tool}(${step.args}) -> ${step.status}. ${card.lesson || ''}`.trim()
      pairs.push({
        prompt: `For the task "${method.title}", what is the correct approach?`,
        chosen,
        rejected,
        meta: { methodId: method.id, antiId: card.id, task: method.title },
      })
    }
  }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'preference.jsonl'), pairs.map((p) => JSON.stringify(p)).join('\n') + (pairs.length ? '\n' : ''))
  return { pairs: pairs.length, out: path.join(outDir, 'preference.jsonl') }
}

export function latestExport(root) {
  const base = path.join(root, 'exports')
  if (!fs.existsSync(base)) return undefined
  const dirs = fs.readdirSync(base).filter((d) => fs.statSync(path.join(base, d)).isDirectory()).sort()
  return dirs.length ? path.join(base, dirs[dirs.length - 1]) : undefined
}
