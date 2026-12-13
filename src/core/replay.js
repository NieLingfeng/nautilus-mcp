import fs from 'node:fs'
import path from 'node:path'

export function readTrajectories(exportDir) {
  const file = path.join(exportDir, 'trajectories.jsonl')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
}

export function listSessions(exportDir) {
  return readTrajectories(exportDir).map((t) => ({
    session: t.session, task: t.task, ok: t.ok, failed: t.failed, steps: (t.steps ?? []).length,
  }))
}

export function replaySession(exportDir, session) {
  const traj = readTrajectories(exportDir).find((t) => t.session === session)
  if (traj === undefined) throw new Error('session not found: ' + session)
  const steps = (traj.steps ?? []).map((s, i) => ({
    index: i + 1,
    tool: s.tool,
    args: s.args,
    status: s.status,
    observation: s.observation || '',
    error: s.error || '',
    lesson: s.lesson || '',
  }))
  return { session: traj.session, task: traj.task, ok: traj.ok, failed: traj.failed, steps }
}
