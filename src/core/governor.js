// 跨框架的任务治理：工具调用预算 + 墙钟预算；由客户端在每次工具调用前后 tick。
export class Governor {
  constructor(options = {}) {
    this.timeBudgetMs = Math.max(10000, Number(options.timeBudgetMs ?? process.env.NAUTILUS_TIME_BUDGET_MS ?? 180000))
    this.toolBudget = Math.max(1, Number(options.toolBudget ?? process.env.NAUTILUS_TOOL_BUDGET ?? 40))
    this.sessions = new Map()
  }

  ensure(session) {
    const key = String(session ?? 'default')
    if (!this.sessions.has(key)) this.sessions.set(key, { calls: 0, startedAt: null, stopped: false, warnedTime: false, warnedTools: false })
    return this.sessions.get(key)
  }

  tick(session) {
    const s = this.ensure(session)
    if (s.startedAt === null) s.startedAt = Date.now()
    s.calls += 1
    return this.status(session)
  }

  status(session) {
    const key = String(session ?? 'default')
    const s = this.ensure(key)
    const elapsedMs = s.startedAt === null ? 0 : Date.now() - s.startedAt
    const overTime = elapsedMs > this.timeBudgetMs
    const overTools = s.calls > this.toolBudget
    let advice = 'ok'
    if (s.stopped) advice = 'stopped'
    else if (overTime || overTools) {
      advice = 'converge'
      s.stopped = true
    }
    return { session: key, calls: s.calls, elapsedMs, timeBudgetMs: this.timeBudgetMs, toolBudget: this.toolBudget, overTime, overTools, advice }
  }

  reset(session) {
    this.sessions.delete(String(session ?? 'default'))
  }
}
