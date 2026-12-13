#!/usr/bin/env node
// Claude Code PostToolUse hook -> Nautilus journal
// settings.json:
// "hooks": { "PostToolUse": [{ "matcher": "", "hooks": [{ "type":"command",
//   "command":"node /ABS/bin/nautilus-claude-hook.js --root ~/.nautilus --journal-db ~/.nautilus/nautilus.db" }]}]}
import fs from 'node:fs'
import path from 'node:path'
import { JournalStore } from '../src/core/journal.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', process.env.NAUTILUS_ROOT ?? `${process.env.HOME ?? '/root'}/.nautilus`)
const dbFile = get('journal-db', process.env.NAUTILUS_JOURNAL_DB ?? `${root}/journal.db`)
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')

let payload = {}
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch {}

const tool = String(payload.tool_name ?? payload.tool ?? '')
if (tool !== '') {
  const response = payload.tool_response ?? payload.response ?? {}
  const failed = response?.is_error === true || response?.error !== undefined || response?.success === false
  const observation = typeof response === 'string' ? response : JSON.stringify(response)
  const session = String(payload.session_id ?? payload.session ?? 'claude')
  const cwd = String(payload.cwd ?? '')
  const task = String(process.env.NAUTILUS_TASK ?? (cwd ? path.basename(cwd) : 'claude-code session'))
  try {
    const journal = new JournalStore(dbFile, { namespace })
    journal.log({
      session,
      task,
      tool,
      args: JSON.stringify(payload.tool_input ?? payload.input ?? {}),
      status: failed ? 'error' : 'ok',
      observation,
      error: failed ? observation : '',
      lesson: String(process.env.NAUTILUS_LESSON ?? ''),
      tags: ['claude-code'],
    })
    journal.close()
  } catch (error) {
    process.stderr.write('[nautilus-claude-hook] ' + (error instanceof Error ? error.message : String(error)) + '\n')
  }
}
process.stdout.write('{}\n')
