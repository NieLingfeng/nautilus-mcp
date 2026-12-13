// OpenAI Agents SDK / 任意 JS agent 的记忆工具（HTTP）
const BASE = process.env.NAUTILUS_URL ?? 'http://127.0.0.1:8787'
const TOKEN = process.env.NAUTILUS_TOKEN ?? ''
const headers = { 'content-type': 'application/json', ...(TOKEN ? { authorization: 'Bearer ' + TOKEN } : {}) }

export const memoryContextTool = {
  name: 'memory_context',
  description: '返回跨会话已验证的记忆块，拼进 system prompt。',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  async execute({ query }) {
    const res = await fetch(BASE + '/context', { method: 'POST', headers, body: JSON.stringify({ query }) })
    return (await res.json()).text ?? ''
  },
}

export const memorySaveTool = {
  name: 'memory_save',
  description: '保存一条跨会话记忆（source=user 才会默认注入）。',
  parameters: { type: 'object', properties: { text: { type: 'string' }, source: { type: 'string' } }, required: ['text'] },
  async execute({ text, source = 'user' }) {
    const res = await fetch(BASE + '/memory/save', { method: 'POST', headers, body: JSON.stringify({ text, source }) })
    return res.json()
  },
}
