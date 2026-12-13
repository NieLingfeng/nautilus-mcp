#!/usr/bin/env node
import path from 'node:path'
import { buildDistillSet, buildPreferenceSet, latestExport } from '../src/core/distill.js'

const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', `${process.env.HOME ?? '/root'}/.nautilus`)
const exportDir = get('export', latestExport(root) ?? '')
const outDir = get('out', exportDir ? path.join(exportDir, 'distill') : '')
const holdout = Number(get('holdout', '0.15'))
if (!exportDir) {
  console.error('no export dir: run memory_export first, or pass --export')
  process.exit(1)
}
try {
  const manifest = buildDistillSet({ exportDir: path.resolve(exportDir), outDir: path.resolve(outDir), holdout })
  if (args.includes('--preference')) manifest.preference = buildPreferenceSet({ exportDir: path.resolve(exportDir), outDir: path.resolve(outDir) })
  console.log(JSON.stringify(manifest, null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
