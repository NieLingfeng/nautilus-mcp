#!/usr/bin/env node
import path from 'node:path'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', `${process.env.HOME ?? '/root'}/.nautilus`)
const name = get('name', 'nautilus')
const bin = path.resolve(import.meta.dirname, 'nautilus-mcp.js')
const config = { mcpServers: { [name]: { command: process.execPath, args: [bin, '--root', root] } } }
console.log(JSON.stringify(config, null, 2))
