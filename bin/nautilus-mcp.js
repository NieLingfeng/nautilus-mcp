#!/usr/bin/env node
import { startServer } from '../src/mcp/server.js'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const root = get('root', process.env.NAUTILUS_ROOT ?? `${process.env.HOME ?? '/root'}/.nautilus`)
const dbFile = get('db', process.env.NAUTILUS_DB ?? '')
const namespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
const protocolSecret = get('protocol-secret', process.env.NAUTILUS_PROTOCOL_SECRET ?? '')
const toolProfile = get('tool-profile', process.env.NAUTILUS_TOOL_PROFILE ?? 'full')
const governorEnforce = args.includes('--enforce-governor') || process.env.NAUTILUS_GOVERNOR_ENFORCE === '1'
startServer({ root, dbFile: dbFile === '' ? undefined : dbFile, namespace, protocolSecret: protocolSecret === '' ? undefined : protocolSecret, toolProfile, governorEnforce })
