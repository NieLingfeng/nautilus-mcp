// 跨框架策略：完成即停 + 委派闸门。框架在每次工具结果后调用一次即可。
export function evaluatePolicy(options = {}) {
  const tool = String(options.tool ?? '')
  const resultText = String(options.result ?? '')
  const task = String(options.task ?? '')
  const modules = Number(options.modules ?? 0)
  const hasRules = options.hasRules === true
  const steps = Number(options.steps ?? 0)
  const expectedSteps = Number(options.expectedSteps ?? 0)
  const advice = String(options.advice ?? 'ok')
  const testsPassed = /#\s*fail\s+0\b|0 failing|tests? passed|全部通过/i.test(resultText)
  const largeScale = /(大规模|批量|多个独立|parallel)/i.test(task)
  const delegate = modules >= 12 && largeScale
  const stepsReached = expectedSteps > 0 && steps >= expectedSteps
  const stop = testsPassed || stepsReached || advice === 'converge' || advice === 'stopped'
  const reasons = []
  if (testsPassed) reasons.push('tests passed')
  if (stepsReached) reasons.push('expected steps reached')
  if (advice === 'converge' || advice === 'stopped') reasons.push('budget ' + advice)
  if (hasRules && !delegate) reasons.push('rules: no delegation below 12 modules')
  if (delegate) reasons.push('large-scale parallel: delegation allowed')
  return { stop, delegate, testsPassed, stepsReached, steps, expectedSteps, largeScale, modules, hasRules, advice, reason: reasons.join('; ') }
}
