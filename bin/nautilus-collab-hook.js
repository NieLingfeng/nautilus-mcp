#!/usr/bin/env node
// Claude Code hook → nautilus-mcp collab agent registry.
// Reads the hook payload from stdin (session_id, cwd, hook_event_name) and registers/heartbeats
// this Claude Code session so nautilus-mcp wake jobs can address it.
//
// settings.json (example):
// "hooks": {
//   "SessionStart":      [{ "matcher": "", "hooks": [{ "type": "command", "command": "node <abs>/bin/nautilus-collab-hook.js --db <abs>/nautilus-collab.db" }] }],
//   "UserPromptSubmit":  [{ "matcher": "", "hooks": [{ "type": "command", "command": "node <abs>/bin/nautilus-collab-hook.js --db <abs>/nautilus-collab.db" }] }],
//   "Stop":              [{ "matcher": "", "hooks": [{ "type": "command", "command": "node <abs>/bin/nautilus-collab-hook.js --db <abs>/nautilus-collab.db" }] }],
//   "SessionEnd":        [{ "matcher": "", "hooks": [{ "type": "command", "command": "node <abs>/bin/nautilus-collab-hook.js --db <abs>/nautilus-collab.db" }] }]
// }
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CollabStore } from '../src/core/collab.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const root = process.env.NAUTILUS_ROOT ?? path.join(os.homedir(), '.nautilus')
const dbFile = path.resolve(get('db', process.env.NAUTILUS_COLLAB_DB ?? path.join(root, 'nautilus-collab.db')))
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
let raw = ''
try { raw = fs.readFileSync(0, 'utf8') } catch {}
let payload = {}
try { payload = JSON.parse(raw || '{}') } catch {}

const sessionId = String(payload.session_id ?? payload.sessionId ?? payload.session ?? '')
if (sessionId !== '') {
  const room = String(get('room', payload.cwd ?? payload.workspace ?? process.cwd()))
  const agent = String(get('agent', payload.agent_id ?? payload.agentId ?? 'cc-' + sessionId.slice(0, 8)))
  const event = String(payload.hook_event_name ?? payload.hookEventName ?? payload.event ?? payload.hook_event ?? '')
  let state = 'idle'
  if (/^(UserPromptSubmit|PreToolUse|PostToolUse)$/i.test(event)) state = 'running'
  else if (/^SessionEnd$/i.test(event)) state = 'offline'
  // Stop / SessionStart / Notification → idle (not running)
  try {
    const store = new CollabStore(dbFile, { namespace })
    store.registerAgent({ agent, room, name: 'claude-' + sessionId.slice(0, 8), platform: 'claude-code', session: sessionId, state })
    store.close()
    process.stdout.write(JSON.stringify({ ok: true, agent, room, state }) + '\n')
  } catch (error) {
    process.stderr.write('[nautilus-collab-hook] ' + (error instanceof Error ? error.message : String(error)) + '\n')
  }
} else {
  process.stdout.write('{}\n')
}
