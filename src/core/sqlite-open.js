// 并发安全的 SQLite 打开助手：先 busy_timeout，再 WAL（带锁重试），最后 normal。
// 解决多进程/多连接首次打开新库时 PRAGMA journal_mode=WAL 直接报 database is locked 的冷启动竞态。
import { DatabaseSync } from 'node:sqlite'

const sleepCell = new Int32Array(new SharedArrayBuffer(4))
export function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms)
}

export function isBusyError(error) {
  const text = String(error?.message ?? error)
  return /locked|busy/i.test(text) || error?.errcode === 5 || error?.errcode === 6 || error?.errcode === 261
}

/** 带重试执行 SQL；只对 locked/busy 重试，其它错误立即抛出。 */
export function execWithRetry(db, sql, { attempts = 80, baseMs = 15, maxMs = 150 } = {}) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      db.exec(sql)
      return
    } catch (error) {
      lastError = error
      if (!isBusyError(error)) throw error
      sleepSync(Math.min(maxMs, baseMs + attempt * 5))
    }
  }
  throw lastError
}

/**
 * 打开 SQLite 连接并设置并发安全 PRAGMA。
 * 顺序很关键：busy_timeout 必须最先设置；WAL 切换在冷启动竞态时重试。
 */
export function openDatabase(file, { busyTimeoutMs = 5000 } = {}) {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=' + Math.max(1000, Number(busyTimeoutMs) || 5000))
    execWithRetry(db, 'PRAGMA journal_mode=WAL')
    execWithRetry(db, 'PRAGMA synchronous=NORMAL')
  } catch (error) {
    try { db.close() } catch {}
    throw error
  }
  return db
}
