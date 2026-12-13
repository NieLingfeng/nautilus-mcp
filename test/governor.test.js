import test from 'node:test'
import assert from 'node:assert/strict'
import { Governor } from '../src/core/governor.js'

test('工具预算触发 converge 后 stopped', () => {
  const g = new Governor({ toolBudget: 3, timeBudgetMs: 60000 })
  g.tick('s'); g.tick('s'); g.tick('s')
  assert.equal(g.status('s').advice, 'ok')
  const over = g.tick('s')
  assert.equal(over.overTools, true)
  assert.equal(over.advice, 'converge')
  assert.equal(g.status('s').advice, 'stopped')
})

test('reset 清空计数', () => {
  const g = new Governor({ toolBudget: 2, timeBudgetMs: 60000 })
  g.tick('s'); g.tick('s'); g.tick('s')
  assert.equal(g.status('s').overTools, true)
  g.reset('s')
  const status = g.status('s')
  assert.equal(status.calls, 0)
  assert.equal(status.advice, 'ok')
})

test('不同 session 独立', () => {
  const g = new Governor({ toolBudget: 2, timeBudgetMs: 60000 })
  g.tick('a'); g.tick('a'); g.tick('a')
  assert.equal(g.status('a').overTools, true)
  assert.equal(g.status('b').overTools, false)
})
