import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from './store.js'
import { JournalStore } from './journal.js'

/** 从 Nautilus(DSH 插件) 的 memories.jsonl 导入到跨框架核心库 */
export function importMemories({ from, to, includeTraces = false }) {
  if (!fs.existsSync(from)) throw new Error('source not found: ' + from)
  const store = new MemoryStore(to)
  const before = store.stats().total
  let imported = 0
  let skippedTrace = 0
  let duplicate = 0
  let invalid = 0
  for (const line of fs.readFileSync(from, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    let row
    try { row = JSON.parse(line) } catch { invalid++; continue }
    if (row?.kind === 'trace' && includeTraces !== true) { skippedTrace++; continue }
    if (typeof row?.text !== 'string' || row.text.trim() === '') { invalid++; continue }
    try {
      const result = store.save({
        id: row.id,
        layer: row.layer === 'episodic' ? 'episodic' : 'semantic',
        kind: row.kind,
        text: row.text,
        tags: row.tags,
        entities: row.entities,
        confidence: row.confidence,
        source: row.source,
        verified: row.verified,
        tier: row.tier === undefined && row.verified === undefined ? 'verified' : row.tier,
        evidenceRefs: row.evidenceRefs,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })
      if (result.duplicate) duplicate++
      else imported++
    } catch { invalid++ }
  }
  return { from, to, before, after: store.stats().total, imported, duplicate, skippedTrace, invalid }
}

/** 从 DSH 插件 task-journal.jsonl 导入决策轨迹到跨框架 JournalStore */
export function importJournal({ from, to, namespace = 'default' }) {
  if (!fs.existsSync(from)) throw new Error('journal not found: ' + from)
  const store = new JournalStore(to, { namespace })
  let imported = 0
  let skipped = 0
  let invalid = 0
  for (const line of fs.readFileSync(from, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    let row
    try { row = JSON.parse(line) } catch { invalid++; continue }
    if (typeof row?.tool !== 'string' || row.tool === '') { invalid++; continue }
    const precondition = String(row.precondition ?? '')
    if (/(评测|只输出答案|逐题作答|知识问答测试)/.test(precondition)) { skipped++; continue }
    const status = String(row.observation?.status ?? row.status ?? 'ok')
    const ms = row.observation?.ms ?? row.ms ?? null
    store.log({
      session: String(row.session ?? 'imported'),
      task: precondition.split(' | ')[0].slice(0, 300),
      tool: row.tool,
      args: precondition,
      status,
      ms,
      quality: row.quality ?? null,
    })
    imported++
  }
  return { from, to, imported, skipped, invalid }
}
