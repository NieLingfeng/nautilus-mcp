// Collab wake helpers: trigger detection + standard wake prompt.
// Pure functions only (no DB); CollabStore owns persistence/leases.

const AT_ALL_RE = /@all|@全体|@所有人/i
const COLLAB_INVITE_RE = /^[\s\u3000【\[（(]*协作邀请/
const USER_AUTHORS = new Set(['用户', '你', 'user', 'panel', 'human'])

export function isAtAll(text) {
  return AT_ALL_RE.test(String(text ?? ''))
}

export function isCollabInvite(text) {
  return COLLAB_INVITE_RE.test(String(text ?? ''))
}

export function isUserAuthored(message) {
  if (!message) return false
  if (message.role === 'user' || message.fromUser === true) return true
  const author = String(message.author ?? '').trim().toLowerCase()
  return USER_AUTHORS.has(author)
}

/** Why a just-posted message should wake idle agents (null = no wake). */
export function wakeReasonFor(message) {
  if (!message) return null
  if (isCollabInvite(message.text)) return 'invite'
  if (isUserAuthored(message) && isAtAll(message.text)) return 'at-all'
  return null
}

/** Canonical prompt handed to a platform adapter. The agent must call group_read first. */
export function buildWakePrompt(job) {
  const room = String(job?.room ?? '')
  const agent = String(job?.agent ?? '')
  const seq = Number(job?.seq ?? 0)
  const reason = job?.reason === 'invite' ? '协作邀请' : '用户@all'
  const author = String(job?.author ?? '某会话')
  // F-W4：只放短摘要，完整原文由 group_read 拉取，避免同一长文在 prompt 里再灌一遍。
  const raw = String(job?.text ?? '').replace(/\s+/g, ' ').trim()
  const text = raw.length > 160 ? raw.slice(0, 160) + '…' : raw
  return [
    '【群协作·强制唤醒】这是群系统通知，不是用户私聊。',
    '房间「' + room + '」有新消息（seq ' + seq + '，触发：' + reason + '）：',
    author + '（摘要，完整原文以 group_read 为准）：' + text,
    '请先调用 group_read({ room: ' + JSON.stringify(room) + ', agent: ' + JSON.stringify(agent) + ' })：它只返回你上次游标之后的未读增量，不会重灌历史。',
    '若这条消息需要你执行：用 group_post(kind="claim") 认领并说明你做什么，完成后 group_post(kind="report") 带证据；不归你负责或无法执行，就发一条 kind="note" 说明并忽略。不要重复别人已认领的工作。',
    '默认不用闲聊回复。',
  ].join('\n')
}
