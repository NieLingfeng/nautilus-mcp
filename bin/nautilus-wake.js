#!/usr/bin/env node
// nautilus-wake: a small cross-platform wake consumer for nautilus-mcp's collab wake queue.
//
// The MCP server itself cannot inject a user turn into an idle client session. This runner
// leases wake jobs from the SQLite queue and hands them to a platform adapter:
//   --adapter file        append job lines to --out (for testing / custom supervisors)
//   --adapter command     run --command via shell; prompt/ids come in NAUTILUS_WAKE_* env vars
//   --adapter claude-code spawn: claude --bg --resume <session> <prompt>   (experimental)
// With no adapter the jobs are printed as JSON to stdout (lease only; ack manually).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { CollabStore } from '../src/core/collab.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const has = (name) => args.includes('--' + name)
if (has('help') || has('h')) {
  console.log(`nautilus-wake — lease and dispatch collab wake jobs

Options:
  --db <file>           collab sqlite file (default $NAUTILUS_COLLAB_DB or ~/.nautilus/nautilus-collab.db)
  --namespace <name>    default: default
  --agent <agentId>     only lease jobs for this registered agent
  --platform <name>     only lease jobs for agents registered on this platform (e.g. claude-code)
  --lease-ms <ms>       wake lease duration (default 60000)
  --interval <ms>       idle sleep between polls (default 2000)
  --once                lease/handle one batch then exit
  --adapter <name>      file | command | claude-code | print (default print)
  --out <file>          required for --adapter file
  --command <cmd>       shell command for --adapter command (reads NAUTILUS_WAKE_PROMPT etc.)
  --claude-bin <bin>    claude executable for --adapter claude-code (default: claude)
  --limit <n>           max jobs per lease (default 5)
`)
  process.exit(0)
}
const root = process.env.NAUTILUS_ROOT ?? path.join(os.homedir(), '.nautilus')
const dbFile = path.resolve(get('db', process.env.NAUTILUS_COLLAB_DB ?? path.join(root, 'nautilus-collab.db')))
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
const agent = get('agent', '')
const platform = get('platform', '')
const leaseMs = Number(get('lease-ms', '60000'))
const interval = Math.max(100, Number(get('interval', '2000')))
const adapter = get('adapter', 'print')
const outFile = get('out', '')
const command = get('command', '')
const claudeBin = get('claude-bin', process.env.NAUTILUS_CLAUDE_BIN ?? 'claude')
const once = has('once')
const limit = Number(get('limit', '5'))
if (adapter === 'file' && !outFile) { console.error('--adapter file requires --out <file>'); process.exit(2) }
if (adapter === 'command' && !command) { console.error('--adapter command requires --command <cmd>'); process.exit(2) }

const store = new CollabStore(dbFile, { namespace })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function runShell(commandLine, job) {
  return new Promise((resolve) => {
    const child = spawn(commandLine, { shell: true, env: {
      ...process.env,
      NAUTILUS_WAKE_PROMPT: job.prompt,
      NAUTILUS_WAKE_AGENT: job.agent,
      NAUTILUS_WAKE_AGENT_NAME: job.agentName,
      NAUTILUS_WAKE_SESSION: job.session,
      NAUTILUS_WAKE_ROOM: job.room,
      NAUTILUS_WAKE_SEQ: String(job.seq),
      NAUTILUS_WAKE_JOB: String(job.id),
      NAUTILUS_WAKE_REASON: job.reason,
    } })
    let stderrText = ''
    child.stderr?.on('data', (d) => { stderrText += String(d) })
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    child.on('exit', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: `adapter exit ${code}: ${stderrText.slice(-300)}` }))
  })
}

function resolveClaudeBin(bin) {
  // Windows: the bare `claude` on PATH is a .ps1/.cmd shim; CreateProcess(shell:false)
  // needs a real executable. Prefer the concrete claude.exe next to the npm shim.
  if (process.platform !== 'win32' || /[\\/]/.test(bin) || /\.exe$/i.test(bin)) return bin
  const candidates = [
    path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(path.dirname(process.execPath), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return bin
}

function runClaude(job) {
  return new Promise((resolve) => {
    if (!job.session) { resolve({ ok: false, error: 'claude-code adapter needs a registered session ref' }); return }
    // shell:false + real .exe: keeps multi-line prompts intact (shell:true/cmd truncates at the first newline)
    const child = spawn(resolveClaudeBin(claudeBin), ['--bg', '--resume', job.session, job.prompt], {
      shell: false, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderrText = ''
    child.stderr?.on('data', (d) => { stderrText += String(d) })
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    child.on('exit', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: `claude exit ${code}: ${stderrText.slice(-300)}` }))
  })
}

async function handle(job) {
  if (adapter === 'file') {
    fs.appendFileSync(outFile, JSON.stringify(job) + '\n')
    return { ok: true }
  }
  if (adapter === 'command') return runShell(command, job)
  if (adapter === 'claude-code') return runClaude(job)
  process.stdout.write(JSON.stringify(job) + '\n')
  return { ok: null, manual: true }
}

async function main() {
  let handled = 0
  for (;;) {
    const jobs = store.leaseWake({ agent: agent === '' ? undefined : agent, platform: platform === '' ? undefined : platform, leaseMs, limit })
    if (jobs.length === 0) {
      if (once) break
      await sleep(interval)
      continue
    }
    for (const job of jobs) {
      const result = await handle(job)
      if (result.ok === true) store.ackWake(job.id, { status: 'done', leaseToken: job.leaseToken, attempt: job.attempts })
      else if (result.ok === false) store.ackWake(job.id, { status: 'failed', error: result.error, leaseToken: job.leaseToken, attempt: job.attempts })
      handled += 1
      if (once && handled >= limit) break
    }
    if (once) break
  }
  store.close()
  if (once) process.stdout.write(JSON.stringify({ handled }) + '\n')
}

main().catch((error) => {
  console.error('[nautilus-wake] ' + (error instanceof Error ? error.message : String(error)))
  try { store.close() } catch {}
  process.exit(1)
})
