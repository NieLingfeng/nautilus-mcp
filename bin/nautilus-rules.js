#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from '../src/core/store.js'
import { SqliteStore } from '../src/core/sqlite-store.js'
import { buildContext } from '../src/adapters/context.js'
import { renderRules, upsertBlock } from '../src/adapters/rules.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', `${process.env.HOME ?? '/root'}/.nautilus`)
const db = get('db', process.env.NAUTILUS_DB ?? '')
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
const query = get('query', '项目规则')
const maxChars = Number(get('max-chars', '2000'))
const target = get('target', 'generic')
const defaultOut = target === 'cursor' ? '.cursor/rules/nautilus.mdc' : target === 'claude' ? 'CLAUDE.md' : 'NAUTILUS_CONTEXT.md'
const out = path.resolve(get('out', defaultOut))
const store = db !== '' ? new SqliteStore(path.resolve(db), { namespace }) : new MemoryStore(root)

function writeOnce() {
  const ctx = buildContext(store, { query, maxChars })
  const block = renderRules(ctx.text, { target })
  const existing = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : ''
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, upsertBlock(existing, block))
  return { out, target, chars: ctx.chars, hits: ctx.hits.length, at: new Date().toISOString() }
}

console.log(JSON.stringify(writeOnce()))
if (args.includes('--watch')) {
  const source = db !== '' ? path.resolve(db) : path.join(root, 'memories.jsonl')
  let last = 0
  fs.watchFile(source, { interval: 1000 }, () => {
    try {
      const stat = fs.statSync(source)
      if (stat.mtimeMs === last) return
      last = stat.mtimeMs
      console.log(JSON.stringify(writeOnce()))
    } catch {}
  })
  process.stderr.write('[nautilus-rules] watching ' + source + '\n')
}
