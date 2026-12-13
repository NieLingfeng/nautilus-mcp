#!/usr/bin/env node
import path from 'node:path'
import { listSessions, replaySession } from '../src/core/replay.js'
import { latestExport } from '../src/core/distill.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', `${process.env.HOME ?? '/root'}/.nautilus`)
const exportDir = get('export', latestExport(root) ?? '')
const session = get('session', '')
if (!exportDir) { console.error('no export dir'); process.exit(1) }
try {
  if (session !== '') {
    const result = replaySession(exportDir, session)
    if (args.includes('--json')) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`session ${result.session} | task: ${result.task} | ok=${result.ok}`)
      for (const s of result.steps) {
        console.log(`${s.index}. ${s.tool}(${s.args}) -> ${s.status}`)
        if (s.observation) console.log('   observation:', s.observation)
        if (s.error) console.log('   error:', s.error)
        if (s.lesson) console.log('   lesson:', s.lesson)
      }
    }
  } else {
    console.log(JSON.stringify(listSessions(exportDir), null, 2))
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
