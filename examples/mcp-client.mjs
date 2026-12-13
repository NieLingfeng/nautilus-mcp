// 最小 MCP 客户端：验证任意框架都能按同一协议接入。
import { spawn } from 'node:child_process'
import readline from 'node:readline'

const bin = new URL('../bin/nautilus-mcp.js', import.meta.url).pathname
const root = process.argv[2] ?? '/tmp/nautilus-e2e'
const child = spawn(process.execPath, [bin, '--root', root, '--db', root + '/nautilus.db'], { stdio: ['pipe', 'pipe', 'inherit'] })
const rl = readline.createInterface({ input: child.stdout })
const pending = new Map()
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const waiter = pending.get(msg.id)
  if (waiter) { pending.delete(msg.id); waiter(msg) }
})
let seq = 0
const call = (method, params) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
})
const tool = async (name, args) => {
  const res = await call('tools/call', { name, arguments: args })
  return JSON.parse(res.result.content[0].text)
}

const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } })
console.log('initialize:', init.result.serverInfo)
await tool('memory_save', { text: '项目规则：错误前缀是 [NAUT]', source: 'user' })
const recall = await tool('memory_recall', { query: '错误前缀' })
const context = await tool('memory_context', { query: '项目规则' })
const policy = await tool('policy_check', { result: '# fail 0' })
await tool('journal_log', { session: 'e2e', task: '演示', tool: 'bash', args: 'npm test', status: 'ok', quality: 'good' })
const exported = await tool('memory_export', {})
console.log(JSON.stringify({ recall: recall.count, contextChars: context.chars, stop: policy.stop, exportDir: exported.dir, trajectories: exported.trajectories }, null, 2))
child.kill()
