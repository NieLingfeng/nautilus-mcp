import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listSessions, replaySession } from '../src/core/replay.js'

test('replay: 列出并复现轨迹', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-replay-'))
  fs.writeFileSync(path.join(dir, 'trajectories.jsonl'), JSON.stringify({
    session: 's1', task: '修 bug', ok: true, failed: false,
    steps: [{ tool: 'bash', args: 'npm test', status: 'ok', observation: 'pass' }],
  }) + '\n')
  const list = listSessions(dir)
  assert.equal(list.length, 1)
  const r = replaySession(dir, 's1')
  assert.equal(r.steps[0].tool, 'bash')
  assert.equal(r.steps[0].observation, 'pass')
})
