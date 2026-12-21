// 共享导出实现：MCP / HTTP 的同步路径与后台 worker 都走这里，避免逻辑分叉。
import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from './store.js'
import { SqliteStore } from './sqlite-store.js'
import { JournalStore } from './journal.js'
import { cleanFactRecords } from './safety.js'

let exportSeq = 0
export function nextExportDir(baseDir) {
  exportSeq += 1
  return path.join(baseDir, 'exports', `${Date.now()}-${exportSeq}`)
}

export function questionOf(fact) {
  const entity = (fact.entities ?? [])[0]
  if (fact.kind === 'preference') return '我的长期偏好是什么？请完整复述。'
  if (fact.kind === 'fact') return entity ? `关于「${entity}」，你记得的事实是什么？` : '关于这件事，你记得的事实是什么？'
  if (fact.kind === 'insight') return '这条经验/方法是什么？'
  return '这条长期笔记的内容是什么？'
}

function openStores({ root, dbFile, namespace, journalFile }) {
  const store = dbFile !== undefined ? new SqliteStore(dbFile, { namespace }) : new MemoryStore(root)
  const journal = new JournalStore(journalFile ?? dbFile ?? path.join(root, 'journal.db'), { namespace })
  return { store, journal }
}

export function exportMemory({ root, dbFile, namespace, journalFile, dir, onProgress }) {
  const { store, journal } = openStores({ root, dbFile, namespace, journalFile })
  try {
  onProgress?.(0.05)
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
  onProgress?.(0.35)
  const decisionData = journal.export(dir)
  onProgress?.(0.85)
  const sessions = journal.trajectories().map((t) => ({ session: t.session, task: t.task, ok: t.ok, failed: t.failed, steps: t.steps.length }))
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), facts: facts.length, sft: sft.length, ...decisionData, sessions }, null, 2))
  onProgress?.(1)
  return { dir, facts: facts.length, sft: sft.length, ...decisionData, rejected }
  } finally {
    try { store.close?.() } catch {}
    try { journal.close?.() } catch {}
  }
}

export function exportJournal({ root, dbFile, namespace, journalFile, dir, onProgress }) {
  const { journal } = openStores({ root, dbFile, namespace, journalFile })
  try {
    onProgress?.(0.1)
    const result = journal.export(dir)
    onProgress?.(1)
    return result
  } finally {
    try { journal.close?.() } catch {}
  }
}
