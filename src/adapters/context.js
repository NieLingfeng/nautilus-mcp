// 生成可直接拼进 system prompt 的记忆块（通用适配层）
export function buildContext(store, options = {}) {
  const query = String(options.query ?? '').trim()
  const maxChars = Math.min(8000, Math.max(200, Number(options.maxChars ?? 2000)))
  const limit = Math.min(20, Math.max(1, Number(options.limit ?? 8)))
  const minTier = options.minTier ?? 'verified'
  const hits = query === ''
    ? store.list({ tier: minTier, limit }).filter((r) => r.layer === 'semantic').map((record) => ({ record, score: 0 }))
    : store.search(query, { minTier, limit })
  const header = '【长期记忆（已验证）】以下是跨会话事实/偏好/规则；回答时遵守，不确定就说不确定。'
  const lines = []
  let used = 0
  const budget = Math.max(0, maxChars - header.length - 1)
  for (const hit of hits) {
    const line = `- [${hit.record.tier}] ${hit.record.text}`
    if (used + line.length > budget) break
    lines.push(line)
    used += line.length + 1
  }
  const text = lines.length === 0 ? '' : header + '\n' + lines.join('\n')
  return { text, hits: hits.map((h) => ({ id: h.record.id, tier: h.record.tier, text: h.record.text })), chars: text.length, maxChars }
}
