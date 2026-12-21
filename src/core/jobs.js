// 后台导出任务队列：把 memory_export / journal_export 从请求路径移出，返回 jobId 供轮询。
import { Worker } from 'node:worker_threads'

let jobSeq = 0
const MAX_JOBS = 100

function view(job) {
  return {
    id: job.id, type: job.type, status: job.status, progress: job.progress,
    createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    ...(job.payload?.dir !== undefined ? { dir: job.payload.dir } : {}),
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  }
}

export class JobQueue {
  constructor({ concurrency = 2 } = {}) {
    this.concurrency = Math.max(1, concurrency)
    this.jobs = new Map()
    this.pending = []
    this.active = 0
    this.waiters = new Map()
  }

  enqueue(type, payload) {
    jobSeq += 1
    const job = { id: `job-${Date.now().toString(36)}-${jobSeq}`, type, status: 'queued', progress: 0, createdAt: Date.now(), payload }
    this.jobs.set(job.id, job)
    while (this.jobs.size > MAX_JOBS) {
      const oldest = [...this.jobs.values()].find((j) => j.status !== 'running' && j.status !== 'queued')
      if (oldest === undefined) break
      this.jobs.delete(oldest.id)
    }
    this.pending.push(job)
    this._pump()
    return view(job)
  }

  get(id) {
    const job = this.jobs.get(String(id))
    return job === undefined ? undefined : view(job)
  }

  list({ limit = 50 } = {}) {
    return [...this.jobs.values()].slice(-Math.max(1, Math.min(100, Number(limit) || 50))).map(view)
  }

  /** 取消排队中的任务；运行中的任务不中断（worker 自然完成）。 */
  cancel(id) {
    const job = this.jobs.get(String(id))
    if (job === undefined) return undefined
    if (job.status === 'queued') {
      job.status = 'cancelled'
      job.finishedAt = Date.now()
      this.pending = this.pending.filter((j) => j !== job)
      this._settle(job.id)
    }
    return view(job)
  }

  wait(id, timeoutMs = 30000) {
    const job = this.jobs.get(String(id))
    if (job === undefined) return Promise.resolve(undefined)
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') return Promise.resolve(view(job))
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waiters.delete(job.id); resolve(view(job)) }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      const list = this.waiters.get(job.id) ?? []
      list.push(() => { clearTimeout(timer); resolve(view(job)) })
      this.waiters.set(job.id, list)
    })
  }

  _settle(id) {
    const list = this.waiters.get(id)
    if (list === undefined) return
    this.waiters.delete(id)
    for (const fn of list) fn()
  }

  _pump() {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift()
      if (job.status !== 'queued') continue
      this._run(job)
    }
  }

  _run(job) {
    this.active += 1
    job.status = 'running'
    job.startedAt = Date.now()
    job.progress = 0
    let worker
    try {
      worker = new Worker(new URL('./export-worker.js', import.meta.url), { workerData: job.payload })
    } catch (error) {
      this._finish(job, 'failed', String(error?.message ?? error))
      return
    }
    worker.on('message', (msg) => {
      if (msg?.type === 'progress') job.progress = Math.max(0, Math.min(1, Number(msg.progress) || 0))
      else if (msg?.type === 'done') { job.result = msg.result; job.progress = 1 }
      else if (msg?.type === 'error') job.error = String(msg.error ?? 'export failed')
    })
    worker.on('error', (error) => { job.error = String(error?.message ?? error) })
    worker.on('exit', (code) => {
      if (job.error === undefined && code !== 0) job.error = 'worker exited with code ' + code
      if (job.error !== undefined) this._finish(job, 'failed', job.error)
      else this._finish(job, 'done', undefined)
    })
  }

  _finish(job, status, error) {
    this.active = Math.max(0, this.active - 1)
    job.status = status
    job.finishedAt = Date.now()
    if (error !== undefined) job.error = error
    this._settle(job.id)
    this._pump()
  }
}
