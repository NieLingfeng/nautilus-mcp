import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isEvalLike, hasSecret } from './safety.js'

const FORBIDDEN_PROVENANCE = new Set(['claude-output', 'anthropic-output', 'teacher:claude'])
const FORBIDDEN_CARD_AUTHORS = new Set(['claude', 'anthropic', 'unknown'])
function forbidden(record) { return FORBIDDEN_PROVENANCE.has(String(record?.meta?.provenance ?? record?.provenance ?? '')) }
function cardForbidden(card) { return FORBIDDEN_CARD_AUTHORS.has(String(card?.cardAuthor ?? 'template')) }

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

  const rejected = { evalLike: 0, secret: 0, forbiddenProvenance: 0, cardProvenance: 0 }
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
  const holdoutCardIds = []
  const cardTrain = []
  const cardEval = []
  for (const card of methods) {
    if (cardForbidden(card)) { rejected.cardProvenance++; continue }
    const record = cardToSft(card)
    const evidence = card.evidence ?? []
    const inEval = evidence.length > 0 && evidence.some((s) => holdoutSessions.has(s))
    if (inEval) { cardEval.push(record); holdoutCardIds.push(card.id) } else cardTrain.push(record)
  }
  for (const card of antis) {
    if (cardForbidden(card)) { rejected.cardProvenance++; continue }
    const record = cardToSft(card)
    const evidence = card.evidence ?? []
    const inEval = evidence.length > 0 && evidence.some((s) => holdoutSessions.has(s))
    if (inEval) { cardEval.push(record); holdoutCardIds.push(card.id) } else cardTrain.push(record)
  }

  const train = dedupe([...memoryTrain, ...agentTrain, ...cardTrain])
  const evalSet = dedupe([...memoryEval, ...agentEval, ...cardEval])
  fs.mkdirSync(outDir, { recursive: true })
  const write = (name, rows) => fs.writeFileSync(path.join(outDir, name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''))
  write('train.jsonl', train)
  const trainSha = createHash('sha256').update(fs.readFileSync(path.join(outDir, 'train.jsonl'))).digest('hex')
  fs.writeFileSync(path.join(outDir, 'train.sha256'), trainSha + '  train.jsonl\n')
  write('eval.jsonl', evalSet)
  write('holdout.jsonl', evalSet)
  const holdoutRaw = fs.readFileSync(path.join(outDir, 'holdout.jsonl'))
  const holdoutSha = createHash('sha256').update(holdoutRaw).digest('hex')
  const holdoutFrozenAt = new Date().toISOString()
  fs.writeFileSync(path.join(outDir, 'holdout.sha256'), holdoutSha + '  holdout.jsonl\n')
  fs.writeFileSync(path.join(outDir, 'holdout.meta.json'), JSON.stringify({ version: 1, file: 'holdout.jsonl', sha256: holdoutSha, count: evalSet.length, holdoutRatio: holdout, frozenAt: holdoutFrozenAt, rule: 'sha1(key)%%10000 < ratio*10000；训练脚本禁止读取 holdout.jsonl / eval.jsonl', holdoutSessions: [...holdoutSessions], holdoutCardIds, splitKeys: evalSet.map((r) => hash(r.messages?.find((m) => m.role === 'user')?.content ?? messageText(r))) }, null, 2) + '\n')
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
    holdout: { file: 'holdout.jsonl', sha256: holdoutSha, count: evalSet.length, frozenAt: holdoutFrozenAt },
    train: { file: 'train.jsonl', sha256: trainSha },
    estimatedTrainTokens: train.reduce((n, r) => n + Math.ceil(messageText(r).length / 2), 0),
    createdAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}


export function buildPreferenceSet({ exportDir, outDir }) {
  const methods = readJsonl(path.join(exportDir, 'method-cards.jsonl'))
  const antis = readJsonl(path.join(exportDir, 'anti-cards.jsonl'))
  // 优先读 buildDistillSet 冻结的 holdout.meta.json；没有时按同一规则重算 holdout sessions（默认 0.15）
  let holdoutSessions = new Set()
  let holdoutCardIds = new Set()
  let metaFound = false
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(outDir, 'holdout.meta.json'), 'utf8'))
    holdoutSessions = new Set(meta.holdoutSessions ?? [])
    holdoutCardIds = new Set(meta.holdoutCardIds ?? [])
    metaFound = true
  } catch {}
  if (!metaFound) {
    let ratio = 0.15
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'))
      if (Number.isFinite(manifest.holdout)) ratio = manifest.holdout
    } catch {}
    for (const record of readJsonl(path.join(exportDir, 'agent-sft.jsonl'))) {
      const session = record.session ?? messageText(record)
      if (isHoldout(session, ratio)) holdoutSessions.add(session)
    }
  }
  const inHoldout = (card) => holdoutCardIds.has(card.id) || ((card.evidence ?? []).length > 0 && card.evidence.some((s) => holdoutSessions.has(s)))
  const antiByTask = new Map()
  for (const card of antis) {
    const key = String(card.title ?? '').replace(/^Avoid:\s*/i, '').trim().toLowerCase()
    if (!antiByTask.has(key)) antiByTask.set(key, [])
    antiByTask.get(key).push(card)
  }
  const pairs = []
  let skippedHoldout = 0
  for (const method of methods) {
    if (cardForbidden(method)) continue
    if (inHoldout(method)) { skippedHoldout += 1; continue }
    const key = String(method.title ?? '').trim().toLowerCase()
    const anti = antiByTask.get(key)
    if (!anti || anti.length === 0) continue
    const chosen = (method.steps ?? []).map((s, i) => `${i + 1}. ${s.tool}(${s.args}) -> ${s.status}`).join('\n')
    for (const card of anti) {
      if (cardForbidden(card)) continue
      if (inHoldout(card)) { skippedHoldout += 1; continue }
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
  const prefSha = createHash('sha256').update(fs.readFileSync(path.join(outDir, 'preference.jsonl'))).digest('hex')
  fs.writeFileSync(path.join(outDir, 'preference.sha256'), prefSha + '  preference.jsonl\n')
  return { pairs: pairs.length, out: path.join(outDir, 'preference.jsonl'), sha256: prefSha, skippedHoldout, holdout: { sessions: holdoutSessions.size, cards: holdoutCardIds.size } }
}

export function latestExport(root) {
  const base = path.join(root, 'exports')
  if (!fs.existsSync(base)) return undefined
  const dirs = fs.readdirSync(base).filter((d) => fs.statSync(path.join(base, d)).isDirectory()).sort()
  return dirs.length ? path.join(base, dirs[dirs.length - 1]) : undefined
}
