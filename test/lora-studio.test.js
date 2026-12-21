import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHttpServer } from '../src/http/server.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli = path.join(root, 'bin', 'nautilus-lora.js')
const appPy = path.join(root, 'lora-studio', 'app.py')

function findPython() {
  const explicit = process.env.NAUTILUS_PYTHON
  const candidates = explicit ? [[explicit, []]] : (process.platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]])
  for (const [cmd, pre] of candidates) {
    const r = spawnSync(cmd, [...pre, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', windowsHide: true })
    if (!r.error && r.status === 0 && r.stdout.trim() === '3') return { cmd, pre }
  }
  return null
}

async function startUi() {
  const py = findPython()
  if (!py) return null
  const child = spawn(py.cmd, [...py.pre, appPy, '--port', '0'], { cwd: root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('UI server did not start: ' + out.slice(-500) + ' ' + err.slice(-500))), 20000)
    const check = () => {
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//)
      if (m) { clearTimeout(timer); resolve(m[0]) }
      else if (child.exitCode !== null) { clearTimeout(timer); reject(new Error('UI server exited: ' + err.slice(-500))) }
      else setTimeout(check, 100)
    }
    check()
  })
  return { child, base: base.replace(/\/$/, '') }
}

async function stopUi(s) {
  if (!s) return
  try { s.child.kill() } catch {}
  await new Promise((resolve) => { const t = setTimeout(resolve, 2500); s.child.once('exit', () => { clearTimeout(t); resolve() }) })
}

async function jfetch(base, p, body) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const r = await fetch(base + p, init)
  return { status: r.status, body: await r.json() }
}

test('LoRA Studio CLI: --help and --version', () => {
  const h = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', windowsHide: true })
  assert.equal(h.status, 0)
  assert.match(h.stdout, /nautilus-lora/)
  assert.match(h.stdout, /--port/)
  const v = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8', windowsHide: true })
  assert.equal(v.status, 0)
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(v.stdout.trim(), pkg.version)
  assert.equal(pkg.bin['nautilus-lora'], 'bin/nautilus-lora.js')
})

test('HTTP: /lora 302 points at the LoRA Studio', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-lora-http-'))
  const server = createHttpServer({ dbFile: path.join(dir, 'db.sqlite'), token: '', defaultNamespace: 'default' })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = 'http://127.0.0.1:' + server.address().port
    const r = await fetch(base + '/lora', { redirect: 'manual' })
    assert.equal(r.status, 302)
    assert.match(r.headers.get('location'), /127\.0\.0\.1:7860|NAUTILUS_LORA_URL/)
    const panel = await fetch(base + '/')
    assert.match(await panel.text(), /LoRA Studio/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('LoRA Studio UI server: bootstrap, validate, data health, dataset builder, inspect, presets, error guards', async () => {
  const ui = await startUi()
  if (!ui) { console.log('SKIP: no Python 3 available'); return }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'naut-lora-ui-'))
  const prevPresets = fs.existsSync(path.join(root, 'lora-studio', 'presets.json')) ? fs.readFileSync(path.join(root, 'lora-studio', 'presets.json'), 'utf8') : null
  try {
    // --- bootstrap / state
    let r = await jfetch(ui.base, '/api/bootstrap')
    assert.equal(r.status, 200)
    assert.equal(r.body.version, '0.12.0')
    assert.ok(Array.isArray(r.body.models) && Array.isArray(r.body.datasets) && Array.isArray(r.body.presets))
    assert.ok(r.body.presets.some((p) => p.id === 'fast' && p.builtin === true))
    assert.equal(r.body.env.trainScript, true)
    r = await jfetch(ui.base, '/api/state')
    assert.equal(r.status, 200)
    assert.ok(r.body.status === 'idle')
    assert.ok(Array.isArray(r.body.runs) && Array.isArray(r.body.queue) && r.body.eval && r.body.disk)
    const page = await fetch(ui.base + '/')
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /LoRA Fine-tuning Studio/)
    assert.match(html, /id="queueBtn"/)
    assert.match(html, /id="datasetHealthBtn"/)
    assert.match(html, /id="evalBtn"/)

    // --- temporary tiny model + sha-frozen dataset
    const model = path.join(tmp, 'tiny-model'); fs.mkdirSync(model)
    fs.writeFileSync(path.join(model, 'config.json'), JSON.stringify({ model_type: 'tiny', architectures: ['TinyForCausalLM'], max_position_embeddings: 2048, vocab_size: 100, hidden_size: 8, num_hidden_layers: 1, num_attention_heads: 1 }))
    fs.writeFileSync(path.join(model, 'tokenizer.json'), '{}')
    const trainDir = path.join(tmp, 'tiny-data'); fs.mkdirSync(trainDir)
    const trainPath = path.join(trainDir, 'train.jsonl')
    const rows = [
      { messages: [{ role: 'user', content: 'What is 1+1?' }, { role: 'assistant', content: '2. #### 2' }] },
      { messages: [{ role: 'user', content: 'What is 2+2?' }, { role: 'assistant', content: '4. #### 4' }] },
      { messages: [{ role: 'user', content: 'What is 3+3?' }, { role: 'assistant', content: '6. #### 6' }] },
      { messages: [{ role: 'user', content: 'What is 4+4?' }, { role: 'assistant', content: '8. #### 8' }] }
    ]
    fs.writeFileSync(trainPath, rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
    fs.writeFileSync(path.join(trainDir, 'train.sha256'), crypto.createHash('sha256').update(fs.readFileSync(trainPath)).digest('hex') + '  train.jsonl\n')

    // --- inspect
    r = await jfetch(ui.base, '/api/model/inspect', { path: model })
    assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.context, 2048); assert.equal(r.body.vocab_size, 100)
    r = await jfetch(ui.base, '/api/model/inspect', { path: 'ollama:nope' })
    assert.equal(r.status, 200); assert.equal(r.body.ok, false)

    // --- dataset health
    r = await jfetch(ui.base, '/api/dataset/health', { path: trainPath })
    assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.rows, 4); assert.equal(r.body.withFinal, 4); assert.equal(r.body.duplicatePrompts, 0)

    // --- validate/preflight & guard
    const cfg = { model, train: trainPath, epochs: 1, maxLen: 1024, batch: 1, gradAccum: 2, lr: 0.0001, r: 4, alpha: 8, seed: 1, maxSteps: 0, extraArgs: '--no-4bit' }
    r = await jfetch(ui.base, '/api/validate', cfg)
    assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.estimate.totalSteps, 2); assert.ok(r.body.command.includes('--no-4bit')); assert.ok(r.body.command.includes('--smoke'))
    r = await jfetch(ui.base, '/api/validate', { ...cfg, extraArgs: '--train x.jsonl' })
    assert.equal(r.status, 400); assert.match(r.body.error, /extraArgs/)
    r = await jfetch(ui.base, '/api/validate', { ...cfg, train: path.join(tmp, 'missing.jsonl') })
    assert.equal(r.status, 400)

    // --- dataset builder (JSONL + |||), build + auto hash + health
    r = await jfetch(ui.base, '/api/dataset/create', { name: 'unit-test-' + process.pid, text: JSON.stringify(rows[0]) + '\nQ ||| A. #### 4', overwrite: true })
    assert.equal(r.status, 200); assert.equal(r.body.rows, 2); assert.ok(fs.existsSync(r.body.path)); assert.ok(fs.existsSync(path.join(path.dirname(r.body.path), 'train.sha256')))
    const createdDir = path.dirname(r.body.path)
    r = await jfetch(ui.base, '/api/dataset/health', { path: r.body.path })
    assert.equal(r.status, 200); assert.equal(r.body.shaState, 'match'); assert.equal(r.body.rows, 2)
    // overlong / bad line should fail
    r = await jfetch(ui.base, '/api/dataset/create', { name: 'unit-test-' + process.pid + '-bad', text: 'not a row', overwrite: true })
    assert.equal(r.status, 400)
    fs.rmSync(createdDir, { recursive: true, force: true })

    // --- presets (save -> listed -> delete)
    r = await jfetch(ui.base, '/api/presets/save', { name: 'unit-preset-' + process.pid, params: { ...cfg, model: undefined, train: undefined } })
    assert.equal(r.status, 200); const pid = r.body.id
    r = await jfetch(ui.base, '/api/presets')
    assert.ok(r.status === 200 && r.body.presets.some((p) => p.id === pid && p.builtin === false))
    r = await jfetch(ui.base, '/api/presets/delete', { id: pid })
    assert.equal(r.status, 200); assert.ok(!r.body.presets.some((p) => p.id === pid))

    // --- validation errors for eval/runs/artifacts
    r = await jfetch(ui.base, '/api/eval/start', { runId: 'run-19990101-000000', evalPath: '' })
    assert.equal(r.status, 400)
    r = await jfetch(ui.base, '/api/runs/delete', { runId: 'run-19990101-000000' })
    assert.equal(r.status, 400)
    r = await jfetch(ui.base, '/api/queue/clear', {})
    assert.equal(r.status, 200)
    assert.equal(r.body.cleared, 0)
  } finally {
    await stopUi(ui)
    fs.rmSync(tmp, { recursive: true, force: true })
    // restore user presets (tests must not leak state)
    const pf = path.join(root, 'lora-studio', 'presets.json')
    if (prevPresets === null) fs.rmSync(pf, { force: true }); else fs.writeFileSync(pf, prevPresets)
  }
})
