import { expect, test } from 'claude-code/testing'

const NOW = Date.UTC(2026, 0, 1)
const BAND = {
  plugin: 'leakmeter',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const USAGE = {
  startedAt: NOW,
  context: { windowTokens: 1_000_000 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 84.5, resetsAt: new Date(NOW + 130 * 60_000).toISOString() },
    { kind: 'seven_day', percentUsed: 47, resetsAt: new Date(NOW - 1000).toISOString() },
  ],
  promptCache: { isWarm: true, expiresAt: NOW + 47 * 60_000, ttl: '1h', recacheTokens: 120_400 },
}

test('shows limits, cache and countdown on every surface', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: USAGE as never }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    for (const text of [/^85%$/, /resets in 2h 10m/, /^in 47m$/, /then 120k tokens/, /measuring/]) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    // That window has reset: 47% is no longer true.
    expect(await ui.find({ type: 'Text', text: /47%/ })).toBeUndefined()
    await ui.press({ key: 'size' })
    expect(await ui.find({ type: 'Text', text: /resets in/ })).toBeUndefined()
    await ui.press({ key: 'size' })
    await ui.unmount()
  }
})

test('counts main and subagent requests apart, without the first of each', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: { ...USAGE, rateLimits: [] } as never }))
  let usage = { input_tokens: 0, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000, model: 'claude-opus-5-6' }
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage }
  })
  const step = async (agentId?: string) => {
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-6', messageCount: 1, ...(agentId ? { agentId } : {}) })) void _
  }
  await step()
  await step('a')
  usage = { ...usage, cache_read_input_tokens: 900, cache_creation_input_tokens: 100 }
  for (let i = 0; i < 5; i++) await step()
  usage = { ...usage, cache_read_input_tokens: 500, cache_creation_input_tokens: 500 }
  for (let i = 0; i < 5; i++) await step('a')

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^90%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /subagents 50%/ })).toBeDefined()
  await ui.unmount()
})

test('Report runs the CLI of this plugin, and /compact only fills the box', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: USAGE as never }))
  on('session.cwd', () => ({ value: '/repo; rm -rf x' }))
  let argv: readonly string[] = []
  let filled = ''
  on('process.run', (_, e) => {
    argv = e.argv
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.fill', (_, e) => {
    filled = e.text
    return { isFilled: true }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'report' })
  await ui.press({ key: 'compact' })
  expect(argv[1]).toMatch(/bin\/leakmeter\.mjs$/)
  expect(argv.slice(2)).toEqual(['open', '--', '/repo; rm -rf x'])
  expect(filled).toMatch(/^\/compact /)
  await ui.unmount()
})
