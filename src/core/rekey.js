import fs from 'node:fs'
import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

function derive(secret, saltHex) { return scryptSync(secret, Buffer.from(saltHex, 'hex'), 32) }

function decryptBody(key, body) {
  const [ivB64, tagB64, dataB64] = String(body).split('.')
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('corrupt encrypted protocol')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8')
}

function encryptBody(key, plain) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.')
}

/** 把协议库从 oldSecret（可为空=明文）轮换到 newSecret，全部重新加密 */
export function rekeyProtocols({ file, oldSecret, newSecret }) {
  if (typeof newSecret !== 'string' || newSecret === '') throw new Error('newSecret required')
  if (!fs.existsSync(file)) throw new Error('db not found: ' + file)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL')
  try {
    const meta = db.prepare("SELECT value FROM protocol_meta WHERE key = 'salt'").get()
    const oldKey = oldSecret ? derive(oldSecret, meta?.value ?? '') : undefined
    const rows = db.prepare('SELECT id, namespace, body, encrypted FROM protocols').all()
    const newSalt = randomBytes(16).toString('hex')
    const newKey = derive(newSecret, newSalt)
    const encoded = rows.map((row) => {
      let plain
      if (row.encrypted === 1) {
        if (oldKey === undefined) throw new Error('old secret required for encrypted protocols')
        plain = decryptBody(oldKey, row.body)
      } else {
        plain = row.body
      }
      return { id: row.id, body: encryptBody(newKey, plain) }
    })
    db.exec('BEGIN')
    try {
      for (const row of encoded) db.prepare("UPDATE protocols SET body = ?, encrypted = 1, updated_at = ? WHERE id = ?").run(row.body, Date.now(), row.id)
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
