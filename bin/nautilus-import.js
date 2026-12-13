#!/usr/bin/env node
import { importMemories, importJournal } from '../src/core/import.js'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const from = get('from', `${process.env.HOME ?? '/root'}/.dsh/nautilus/memories.jsonl`)
const to = get('to', `${process.env.HOME ?? '/root'}/.nautilus`)
const includeTraces = args.includes('--include-traces')
const journalFrom = get('journal', '')
const journalTo = get('journal-to', `${to}/journal.db`)
try {
  const output = { memories: importMemories({ from, to, includeTraces }) }
  if (journalFrom !== '') output.journal = importJournal({ from: journalFrom, to: journalTo })
  console.log(JSON.stringify(output, null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
