// 导出层二次过滤：评测污染、密钥、过短、重复
const SECRET_RE = /(sk-[A-Za-z0-9]{12,}|api[_-]?key\s*[:=]\s*\S{8,}|token\s*[:=]\s*\S{16,}|密码\s*[:：]\s*\S+)/i
const EVAL_RE = /(评测|只输出答案|逐题作答|benchmark|evaluation|test set|holdout)/i

export function hasSecret(value) {
  return SECRET_RE.test(String(value ?? ''))
}

export function isEvalLike(value) {
  return EVAL_RE.test(String(value ?? ''))
}

export function redact(value) {
  return String(value ?? '')
    .replace(/sk-[A-Za-z0-9]{12,}/g, '[REDACTED_KEY]')
    .replace(/(api[_-]?key\s*[:=]\s*)\S{8,}/gi, '$1[REDACTED]')
    .replace(/(token\s*[:=]\s*)\S{16,}/gi, '$1[REDACTED]')
    .replace(/(密码\s*[:：]\s*)\S+/g, '$1[REDACTED]')
}

export function cleanFactRecords(records) {
  const seen = new Set()
  const kept = []
  const rejected = { evalLike: 0, secret: 0, tooShort: 0, duplicate: 0 }
  for (const record of records) {
    if (record.kind === 'trace' || record.layer === 'episodic') continue
    const blob = record.text + ' ' + (record.tags ?? []).join(' ') + ' ' + (record.entities ?? []).join(' ')
    if (isEvalLike(blob)) { rejected.evalLike++; continue }
    if (hasSecret(blob)) { rejected.secret++; continue }
    if (String(record.text ?? '').trim().length < 4) { rejected.tooShort++; continue }
    const key = String(record.text).replace(/\s+/g, ' ').trim().toLowerCase()
    if (seen.has(key)) { rejected.duplicate++; continue }
    seen.add(key)
    kept.push(record)
  }
  return { kept, rejected }
}
