#!/usr/bin/env node
/**
 * nautilus-lora — launch the local Nautilus LoRA Studio web UI.
 *
 * The UI itself is Python (stdlib HTTP server + HTML), shipped in ../lora-studio.
 * This wrapper finds a Python interpreter and launches it. Training still uses
 * distill/train_qlora.py; the UI never reads eval/holdout for training.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const app = path.join(pkgRoot, 'lora-studio', 'app.py')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes('--' + name)
const opt = (name, fallback) => {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback
}

if (flag('help') || flag('h')) {
  console.log(`nautilus-lora — local LoRA/QLoRA Studio UI

Usage:
  nautilus-lora [--port 7860] [--host 127.0.0.1] [--open] [--python /path/to/python]
  nautilus-lora --help | --version

Environment:
  NAUTILUS_PYTHON      Python interpreter with torch/transformers/peft/datasets/bitsandbytes
  NAUTILUS_LORA_PORT   default port (7860)
  NAUTILUS_LORA_HOST   default host (127.0.0.1)

Notes:
  • The UI is local-only (127.0.0.1) and shipped in lora-studio/.
  • Training uses distill/train_qlora.py (4-bit QLoRA, empty_cache after each step).
  • Python dependencies are NOT installed by npm. If they are missing, open the UI
    and check the environment badges, or install torch/transformers/peft/datasets/bitsandbytes.

中文：
  nautilus-lora 启动本地 LoRA 微调工作台（默认 http://127.0.0.1:7860/）。
  界面支持简体中文 / English / 日本語 / Español；模型/数据/参数/队列/严格评测。
  训练仍走 distill/train_qlora.py；npm 不会自动安装 PyTorch 等 Python 依赖。
`)
  process.exit(0)
}
if (flag('version') || flag('v')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
  console.log(pkg.version)
  process.exit(0)
}

if (!fs.existsSync(app)) {
  console.error('nautilus-lora: lora-studio/app.py not found at ' + app)
  console.error('If installed from npm, reinstall the package (lora-studio must be included).')
  process.exit(1)
}

function tryPython(cmd, args = []) {
  const r = spawnSync(cmd, [...args, '--version'], { stdio: 'ignore', windowsHide: true })
  return !r.error && r.status === 0
}

function pickPython() {
  const explicit = opt('python', process.env.NAUTILUS_PYTHON || '')
  if (explicit) {
    if (!fs.existsSync(explicit) && !tryPython(explicit)) throw new Error('Python not found: ' + explicit)
    return { cmd: explicit, args: [] }
  }
  const candidates = process.platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]]
  for (const [cmd, args] of candidates) {
    if (tryPython(cmd, args)) return { cmd, args }
  }
  throw new Error('No Python 3 found. Pass --python /path/to/python or set NAUTILUS_PYTHON.')
}

const port = opt('port', process.env.NAUTILUS_LORA_PORT || '7860')
const host = opt('host', process.env.NAUTILUS_LORA_HOST || '127.0.0.1')
let py
try { py = pickPython() } catch (e) { console.error('nautilus-lora: ' + e.message); process.exit(1) }

const pyArgs = [app, '--port', String(port), '--host', String(host)]
if (flag('open')) pyArgs.push('--open')

console.error(`nautilus-lora: ${py.cmd} ${py.args.join(' ')} ${pyArgs.join(' ')}`)
const child = spawn(py.cmd, [...py.args, ...pyArgs], { stdio: 'inherit', cwd: pkgRoot, env: process.env })
const forward = (sig) => { try { child.kill(sig) } catch {} }
process.on('SIGINT', () => forward('SIGINT'))
process.on('SIGTERM', () => forward('SIGTERM'))
child.on('error', (e) => { console.error('nautilus-lora: failed to start Python: ' + e.message); process.exit(1) })
child.on('exit', (code) => process.exit(code ?? 1))
