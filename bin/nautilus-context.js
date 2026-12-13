#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from '../src/core/store.js'
import { SqliteStore } from '../src/core/sqlite-store.js'
import { buildContext } from '../src/adapters/context.js'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', `${process.env.HOME ?? '/root'}/.nautilus`)
const db = get('db', process.env.NAUTILUS_DB ?? '')
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
const query = get('query', '')
const maxChars = Number(get('max-chars', '2000'))
const out = get('out', '')
const store = db !== '' ? new SqliteStore(path.resolve(db), { namespace }) : new MemoryStore(root)
const ctx = buildContext(store, { query, maxChars })
if (out !== '') {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  fs.writeFileSync(out, ctx.text + (ctx.text ? '\n' : ''))
  console.log(JSON.stringify({ out, chars: ctx.chars, hits: ctx.hits.length }))
} else {
  process.stdout.write(ctx.text + (ctx.text ? '\n' : ''))
}
