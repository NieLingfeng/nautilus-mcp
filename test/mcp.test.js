import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

function start(root, extraArgs = [], env = {}) {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'nautilus-mcp.js'), '--root', root, ...extraArgs], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  const lines = []
  const waiters = []
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    lines.push(msg)
    for (const waiter of waiters.splice(0)) waiter()
  })
  const request = (payload) => {
    child.stdin.write(JSON.stringify(payload) + '\n')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for ' + payload.id)), 5000)
      const check = () => {
        const hit = lines.find((m) => m.id === payload.id)
        if (hit) { clearTimeout(timer); resolve(hit) } else waiters.push(check)
      }
      check()
    })
  }
  return { child, request, close: () => { child.kill(); rl.close() } }
}

test('MCP initialize / tools/list / 保存与召回', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root)
  try {
    const init = await s.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })
    assert.equal(init.result.protocolVersion, '2025-06-18')
    assert.equal(init.result.serverInfo.name, 'nautilus-mcp')

    const list = await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.ok(list.result.tools.some((t) => t.name === 'memory_save'))
    assert.ok(list.result.tools.some((t) => t.name === 'memory_recall'))

    const save = await s.request({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_save', arguments: { text: '错误格式用 [NAUT] E1: invalid input', source: 'user' } } })
    const saved = JSON.parse(save.result.content[0].text)
    assert.equal(saved.record.tier, 'verified')

    const recall = await s.request({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: '错误格式' } } })
    const hits = JSON.parse(recall.result.content[0].text)
    assert.equal(hits.count, 1)
  } finally {
    s.close()
  }
})

test('未知工具返回错误而不是崩溃', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root)
  try {
    const res = await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope', arguments: {} } })
    assert.equal(res.error.code, -32602)
  } finally {
    s.close()
  }
})

test('MCP resources：list/read verified 记忆', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root)
  try {
    await s.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_save', arguments: { text: '资源记忆', source: 'user' } } })
    const list = await s.request({ jsonrpc: '2.0', id: 3, method: 'resources/list' })
    assert.equal(list.result.resources.length, 1)
    const read = await s.request({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: list.result.resources[0].uri } })
    assert.equal(read.result.contents[0].text, '资源记忆')
  } finally { s.close() }
})

test('MCP：两次 memory_export 不覆盖同一目录', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root)
  try {
    await s.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_save', arguments: { text: '导出目录测试', source: 'user' } } })
    const a = await s.request({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_export', arguments: {} } })
    const b = await s.request({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_export', arguments: {} } })
    const da = JSON.parse(a.result.content[0].text).dir
    const db = JSON.parse(b.result.content[0].text).dir
    assert.notEqual(da, db)
    assert.ok(fs.existsSync(path.join(da, 'report.json')))
  } finally { s.close() }
})


test('MCP tool profile: lean 只暴露 6 个工具', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root, ['--tool-profile', 'lean'])
  try {
    const list = await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    assert.equal(list.result.tools.length, 6)
    const blocked = await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'protocol_list', arguments: {} } })
    assert.equal(blocked.error.code, -32602)
  } finally { s.close() }
})

test('MCP 硬治理：预算耗尽后拒绝工具调用', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root, ['--enforce-governor'], { NAUTILUS_TOOL_BUDGET: '1' })
  try {
    const a = await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_save', arguments: { text: '预算测试', source: 'user', session: 's' } } })
    assert.equal(a.result.isError, undefined)
    const b = await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: '预算', session: 's' } } })
    assert.equal(b.result.isError, true)
    assert.match(b.result.content[0].text, /governor budget exceeded/)
  } finally { s.close() }
})

test('MCP tool profile: default 暴露 23 个工具（含 collab wake 4 件套）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root, ['--tool-profile', 'default'])
  try {
    const list = await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    assert.equal(list.result.tools.length, 23)
    assert.ok(list.result.tools.some((t) => t.name === 'collab_register'))
    assert.ok(list.result.tools.some((t) => t.name === 'wake_next'))
    assert.ok(list.result.tools.some((t) => t.name === 'wake_ack'))
    assert.ok(list.result.tools.some((t) => t.name === 'wake_status'))
  } finally { s.close() }
})

test('MCP 异步导出：memory_export async=true 走后台任务并可查询进度', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root)
  try {
    await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_save', arguments: { text: '异步导出事实', source: 'user' } } })
    const ex = await s.request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_export', arguments: { async: true } } })
    const job0 = JSON.parse(ex.result.content[0].text)
    assert.match(job0.id, /^job-/)
    let job = job0
    for (let i = 0; i < 100 && job.status !== 'done' && job.status !== 'failed'; i += 1) {
      await new Promise((r) => setTimeout(r, 40))
      const st = await s.request({ jsonrpc: '2.0', id: 100 + i, method: 'tools/call', params: { name: 'job_status', arguments: { id: job0.id } } })
      job = JSON.parse(st.result.content[0].text)
    }
    assert.equal(job.status, 'done')
    assert.ok(job.result.facts >= 1)
    assert.ok(fs.existsSync(path.join(job.result.dir, 'facts.jsonl')))
    assert.ok(fs.existsSync(path.join(job.result.dir, 'report.json')))
    const list = await s.request({ jsonrpc: '2.0', id: 400, method: 'tools/call', params: { name: 'job_list', arguments: {} } })
    const jobs = JSON.parse(list.result.content[0].text).jobs
    assert.ok(jobs.some((j) => j.id === job0.id))
  } finally { s.close() }
})

test('MCP tool profile: full 暴露 32 个工具（含 job_status/job_list）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-mcp-'))
  const s = start(root, ['--tool-profile', 'full'])
  try {
    const list = await s.request({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    assert.equal(list.result.tools.length, 32)
    assert.ok(list.result.tools.some((t) => t.name === 'job_status'))
    assert.ok(list.result.tools.some((t) => t.name === 'job_list'))
  } finally { s.close() }
})
