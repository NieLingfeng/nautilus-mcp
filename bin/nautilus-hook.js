#!/usr/bin/env node
import readline from 'node:readline'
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
const mode = get('mode', process.env.NAUTILUS_HOOK_MODE ?? 'generic')
const store = db !== '' ? new SqliteStore(path.resolve(db), { namespace }) : new MemoryStore(root)

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const lines = []
rl.on('line', (line) => lines.push(line))
rl.on('close', () => {
  let payload = {}
  try { payload = JSON.parse(lines.join('\n') || '{}') } catch {}
  const query = String(payload.prompt ?? payload.user_prompt ?? payload.message ?? '项目规则')
  const ctx = buildContext(store, { query, maxChars: Number(get('max-chars', '2000')) })
  if (mode === 'claude') {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: ctx.text } }) + '\n')
  } else {
    process.stdout.write(JSON.stringify({ context: ctx.text, chars: ctx.chars }) + '\n')
  }
})
