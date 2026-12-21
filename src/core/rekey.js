import fs from 'node:fs'
import { randomBytes, scryptSync, createCipheriv, createDecipheriv, createHmac } from 'node:crypto'
import { openDatabase } from './sqlite-open.js'

const VERSION = 'v2'

function derive(secret, saltHex) { return scryptSync(secret, Buffer.from(saltHex, 'hex'), 32) }
function nsKey(baseKey, namespace) { return createHmac('sha256', baseKey).update('nautilus:ns:' + namespace).digest() }
function aad(namespace, id) { return Buffer.from(`nautilus:${VERSION}:${namespace}:${id}`) }

function decryptBody(baseKey, body, namespace, id) {
  if (String(body).startsWith(VERSION + ':')) {
    const payload = String(body).slice(VERSION.length + 1)
    const [ivB64, tagB64, dataB64] = payload.split('.')
    if (!ivB64 || !tagB64 || !dataB64) throw new Error('corrupt encrypted protocol')
    const key = nsKey(baseKey, namespace)
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
    decipher.setAAD(aad(namespace, id))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
  }
  const [ivB64, tagB64, dataB64] = String(body).split('.')
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('corrupt encrypted protocol')
  const decipher = createDecipheriv('aes-256-gcm', baseKey, Buffer.from(ivB64, 'base64'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
}

function encryptBody(baseKey, plain, namespace, id) {
  const key = nsKey(baseKey, namespace)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(namespace, id))
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${VERSION}:` + [iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.')
}

/** 全量重加密：新 salt + 新 base key + per-namespace key + AAD。 */
export function rekeyProtocols({ file, oldSecret, newSecret }) {
  if (typeof newSecret !== 'string' || newSecret === '') throw new Error('newSecret required')
  if (!fs.existsSync(file)) throw new Error('db not found: ' + file)
  const db = openDatabase(file)
  try {
    const meta = db.prepare("SELECT value FROM protocol_meta WHERE key = 'salt'").get()
    const oldBase = oldSecret ? derive(oldSecret, meta?.value ?? '') : undefined
    const rows = db.prepare('SELECT id, namespace, body, encrypted FROM protocols').all()
    const newSalt = randomBytes(16).toString('hex')
    const newBase = derive(newSecret, newSalt)
    const encoded = rows.map((row) => {
      let plain
      if (row.encrypted === 1) {
        if (oldBase === undefined) throw new Error('old secret required for encrypted protocols')
        plain = decryptBody(oldBase, row.body, row.namespace, row.id)
      } else {
        plain = row.body
      }
      return { id: row.id, body: encryptBody(newBase, plain, row.namespace, row.id) }
    })
    db.exec('BEGIN')
    try {
      for (const row of encoded) db.prepare('UPDATE protocols SET body = ?, encrypted = 1, updated_at = ? WHERE id = ?').run(row.body, Date.now(), row.id)
      db.prepare("INSERT INTO protocol_meta (key, value) VALUES ('salt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(newSalt)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return { file, rekeyed: encoded.length }
  } finally {
    db.close()
  }
}
