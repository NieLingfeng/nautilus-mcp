#!/usr/bin/env node
import path from 'node:path'
import { rekeyProtocols } from '../src/core/rekey.js'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const db = get('db', `${process.env.HOME ?? '/root'}/.nautilus/nautilus-protocol.db`)
const oldSecret = get('old', process.env.NAUTILUS_OLD_SECRET ?? '')
const newSecret = get('new', process.env.NAUTILUS_NEW_SECRET ?? '')
try {
  const result = rekeyProtocols({ file: path.resolve(db), oldSecret, newSecret })
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
