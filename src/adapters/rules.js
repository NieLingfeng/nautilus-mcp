// 把记忆块写成框架规则文件；用标记块做幂等更新
const START = '<!-- nautilus:start -->'
const END = '<!-- nautilus:end -->'

export function renderRules(text, { target = 'generic' } = {}) {
  const body = text.trim() === '' ? '（暂无已验证记忆）' : text.trim()
  if (target === 'cursor') {
    return `---\ndescription: Nautilus 跨会话记忆（自动生成）\nglobs:\nalwaysApply: true\n---\n\n${START}\n${body}\n${END}\n`
  }
  return `${START}\n${body}\n${END}\n`
}

export function upsertBlock(existing, block) {
  const start = existing.indexOf(START)
  const end = existing.indexOf(END)
  if (start >= 0 && end > start) {
    return existing.slice(0, start) + block.trimEnd() + '\n' + existing.slice(end + END.length)
  }
  const prefix = existing.trim() === '' ? '' : existing.replace(/\s+$/, '') + '\n\n'
  return prefix + block
}
