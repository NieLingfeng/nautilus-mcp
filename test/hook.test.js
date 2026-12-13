import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { JournalStore } from '../src/core/journal.js'

test('Claude Code hook 自动写 journal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-hook-'))
  const hook = path.join(import.meta.dirname, '..', 'bin', 'nautilus-claude-hook.js')
  const payload = JSON.stringify({ session_id: 'cc-1', cwd: '/tmp/proj', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { is_error: true, stderr: 'boom' } })
  const result = spawnSync(process.execPath, [hook, '--root', root], { input: payload, encoding: 'utf8' })
  assert.equal(result.status, 0)
  const journal = new JournalStore(path.join(root, 'journal.db'), { namespace: 'default' })
  const rows = journal.list({ session: 'cc-1' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].status, 'error')
  assert.match(rows[0].error, /boom/)
  journal.close()
})
