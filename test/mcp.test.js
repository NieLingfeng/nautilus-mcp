import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

function start(root) {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'nautilus-mcp.js'), '--root', root], { stdio: ['pipe', 'pipe', 'pipe'] })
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
