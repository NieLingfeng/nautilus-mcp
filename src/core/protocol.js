import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, randomBytes, scryptSync, createHmac, createCipheriv, createDecipheriv } from 'node:crypto'
import { openDatabase, execWithRetry, isBusyError, sleepSync } from './sqlite-open.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS protocols (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  keys TEXT NOT NULL DEFAULT '[]',
  encrypted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (namespace, title)
);
CREATE TABLE IF NOT EXISTS protocol_requests (
  id TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  protocol_id TEXT NOT NULL,
  requester TEXT NOT NULL,
  purpose TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_protocol_requests ON protocol_requests(namespace, protocol_id, status);
CREATE TABLE IF NOT EXISTS protocol_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

const VERSION = 'v2'

export function baseKeyFrom(secret, saltHex) {
  return scryptSync(secret, Buffer.from(saltHex, 'hex'), 32)
}

export function namespaceKeyFrom(baseKey, namespace) {
  return createHmac('sha256', baseKey).update('nautilus:ns:' + namespace).digest()
}

export function aadFor(namespace, id) {
  return Buffer.from(`nautilus:${VERSION}:${namespace}:${id}`)
}

function encryptV2(key, body, namespace, id) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aadFor(namespace, id))
  const ciphertext = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()])
  return `${VERSION}:` + [iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.')
}

function decryptV2(key, body, namespace, id) {
  const payload = body.slice(VERSION.length + 1)
  const [ivB64, tagB64, dataB64] = payload.split('.')
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('corrupt encrypted protocol')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
  decipher.setAAD(aadFor(namespace, id))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
}

function decryptLegacy(baseKey, body) {
  const [ivB64, tagB64, dataB64] = String(body).split('.')
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('corrupt encrypted protocol')
  const decipher = createDecipheriv('aes-256-gcm', baseKey, Buffer.from(ivB64, 'base64'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
}

export class ProtocolStore {
  constructor(file, options = {}) {
    this.namespace = String(options.namespace ?? 'default')
    this.secret = typeof options.secret === 'string' && options.secret !== '' ? options.secret : undefined
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = openDatabase(file)
    execWithRetry(this.db, SCHEMA)
    try { this.db.exec('ALTER TABLE protocols ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0') } catch {}
    this.baseKey = undefined
    this.key = undefined
    if (this.secret !== undefined) {
      let saltRow = this.db.prepare("SELECT value FROM protocol_meta WHERE key = 'salt'").get()
      if (saltRow === undefined) {
        const salt = randomBytes(16).toString('hex')
        for (let attempt = 0; attempt < 40; attempt += 1) {
          try {
            this.db.prepare("INSERT OR IGNORE INTO protocol_meta (key, value) VALUES ('salt', ?)").run(salt)
            break
          } catch (error) {
            if (!isBusyError(error)) throw error
            sleepSync(Math.min(150, 15 + attempt * 5))
          }
        }
        saltRow = this.db.prepare("SELECT value FROM protocol_meta WHERE key = 'salt'").get()
        if (saltRow === undefined) throw new Error('protocol salt init failed')
      }
      this.baseKey = baseKeyFrom(this.secret, saltRow.value)
      this.key = namespaceKeyFrom(this.baseKey, this.namespace)
    }
  }

  close() { this.db.close() }

  encrypt(body, id) {
    if (this.key === undefined) return { body, encrypted: 0 }
    return { body: encryptV2(this.key, body, this.namespace, id), encrypted: 1 }
  }

  decrypt(row) {
    if (row.encrypted !== 1) return row.body
    if (this.baseKey === undefined) throw new Error('protocol is encrypted; master secret required')
    try {
      if (String(row.body).startsWith(VERSION + ':')) return decryptV2(this.key, row.body, row.namespace, row.protocol_id)
      return decryptLegacy(this.baseKey, row.body)
    } catch {
      throw new Error('invalid master secret')
    }
  }

  create({ title, body, keys = [] }) {
    if (typeof title !== 'string' || title.trim() === '') throw new Error('title required')
    if (typeof body !== 'string' || body.trim() === '') throw new Error('body required')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    const encoded = this.encrypt(body, id)
    try {
      this.db.prepare('INSERT INTO protocols (id, namespace, title, body, keys, encrypted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, this.namespace, title, encoded.body, JSON.stringify(Array.isArray(keys) ? keys : []), encoded.encrypted, at, at)
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) throw new Error('protocol title already exists')
      throw error
    }
    return { id, title, keys: Array.isArray(keys) ? keys : [], encrypted: encoded.encrypted === 1, createdAt: at }
  }

  list() {
    return this.db.prepare('SELECT id, title, keys, encrypted, created_at, updated_at FROM protocols WHERE namespace = ? ORDER BY created_at DESC')
      .all(this.namespace).map((r) => ({ id: r.id, title: r.title, keys: JSON.parse(r.keys || '[]'), encrypted: r.encrypted === 1, createdAt: r.created_at, updatedAt: r.updated_at }))
  }

  get(id) {
    return this.db.prepare('SELECT * FROM protocols WHERE namespace = ? AND id = ?').get(this.namespace, id)
  }

  request({ protocolId, title, requester = 'agent', purpose = '' }) {
    const protocol = protocolId !== undefined ? this.get(protocolId) : this.db.prepare('SELECT * FROM protocols WHERE namespace = ? AND title = ?').get(this.namespace, title)
    if (protocol === undefined) throw new Error('protocol not found')
    const id = randomUUID().slice(0, 8)
    const at = Date.now()
    this.db.prepare('INSERT INTO protocol_requests (id, namespace, protocol_id, requester, purpose, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.namespace, protocol.id, requester, String(purpose), 'pending', at)
    return { id, protocolId: protocol.id, title: protocol.title, requester, purpose: String(purpose), status: 'pending', createdAt: at }
  }

  decide(requestId, approve, by = 'user') {
    const row = this.db.prepare('SELECT * FROM protocol_requests WHERE namespace = ? AND id = ?').get(this.namespace, requestId)
    if (row === undefined) throw new Error('request not found')
    if (row.status !== 'pending') throw new Error('request already decided')
    const status = approve === true ? 'approved' : 'denied'
    this.db.prepare('UPDATE protocol_requests SET status = ?, decided_at = ?, decided_by = ? WHERE namespace = ? AND id = ?')
      .run(status, Date.now(), String(by), this.namespace, requestId)
    return { id: requestId, status, decidedBy: String(by) }
  }

  requests() {
    return this.db.prepare('SELECT r.id, r.protocol_id, p.title, r.requester, r.purpose, r.status, r.created_at, r.decided_at, r.decided_by FROM protocol_requests r JOIN protocols p ON p.id = r.protocol_id AND p.namespace = r.namespace WHERE r.namespace = ? ORDER BY r.created_at DESC')
      .all(this.namespace).map((r) => ({ id: r.id, protocolId: r.protocol_id, title: r.title, requester: r.requester, purpose: r.purpose, status: r.status, createdAt: r.created_at, decidedAt: r.decided_at, decidedBy: r.decided_by }))
  }

  read(requestId) {
    const row = this.db.prepare('SELECT r.*, p.title, p.body, p.encrypted FROM protocol_requests r JOIN protocols p ON p.id = r.protocol_id AND p.namespace = r.namespace WHERE r.namespace = ? AND r.id = ?').get(this.namespace, requestId)
    if (row === undefined) throw new Error('request not found')
    if (row.status !== 'approved') throw new Error('request not approved')
    return { id: row.id, protocolId: row.protocol_id, title: row.title, body: this.decrypt(row), encrypted: row.encrypted === 1, decidedBy: row.decided_by, decidedAt: row.decided_at }
  }
}
