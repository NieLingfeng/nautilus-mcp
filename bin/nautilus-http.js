#!/usr/bin/env node
import path from 'node:path'
import { createHttpServer } from '../src/http/server.js'
const args = process.argv.slice(2)
const get = (name, fallback) => {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const dbFile = get('db', `${process.env.HOME ?? '/root'}/.nautilus/nautilus.db`)
const port = Number(get('port', process.env.NAUTILUS_PORT ?? '8787'))
const token = get('token', process.env.NAUTILUS_TOKEN ?? '')
const defaultNamespace = get('namespace', process.env.NAUTILUS_NAMESPACE ?? 'default')
const protocolSecret = get('protocol-secret', process.env.NAUTILUS_PROTOCOL_SECRET ?? '')
const governorEnforce = args.includes('--enforce-governor') || process.env.NAUTILUS_GOVERNOR_ENFORCE === '1'
const server = createHttpServer({ dbFile: path.resolve(dbFile), token, defaultNamespace, protocolSecret: protocolSecret === '' ? undefined : protocolSecret, governorEnforce })
server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  console.log(JSON.stringify({ ok: true, url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`, db: path.resolve(dbFile), namespace: defaultNamespace }))
})
