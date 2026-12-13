import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluatePolicy } from '../src/core/policy.js'

test('测试通过 → stop', () => {
  const p = evaluatePolicy({ result: '# fail 0\n# pass 12' })
  assert.equal(p.stop, true)
  assert.equal(p.testsPassed, true)
})

test('有规则且 <12 模块 → 禁止委派', () => {
  const p = evaluatePolicy({ hasRules: true, modules: 8, task: '修多个 bug' })
  assert.equal(p.stop, false)
  assert.equal(p.delegate, false)
  assert.match(p.reason, /no delegation/)
})

test('有规则且 12 模块 + 大规模 → 允许委派', () => {
  const p = evaluatePolicy({ hasRules: true, modules: 12, task: '大规模并行改造' })
  assert.equal(p.delegate, true)
})

test('预算 converge → stop', () => {
  const p = evaluatePolicy({ advice: 'converge' })
  assert.equal(p.stop, true)
})

test('到达期望步数 → stop', () => {
  const p = evaluatePolicy({ steps: 3, expectedSteps: 3 })
  assert.equal(p.stop, true)
  assert.equal(p.stepsReached, true)
  assert.match(p.reason, /expected steps/)
})
