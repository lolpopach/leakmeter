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
  rateLimits: [],
  promptCache: { isWarm: true, expiresAt: NOW + 47 * 60_000, ttl: '1h', recacheTokens: 120_400 },
}

test('says how long a break may be, then what going on costs, on every surface', async ($, on) => {
  let now = NOW
  on('clock.now', () => ({ value: now }))
  on('session.usage', () => ({ value: USAGE as never }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    now = NOW
    const early = await $.ui.mount({ ...BAND, surface })
    expect(await early.find({ type: 'Text', text: /^47 min$/ })).toBeDefined()
    expect(await early.find({ type: 'Text', text: /nothing so far/ })).toBeDefined()
    await early.press({ key: 'size' })
    expect(await early.find({ type: 'Text', text: /nothing so far/ })).toBeUndefined()
    await early.press({ key: 'size' })
    await early.unmount()

    now = NOW + 48 * 60_000
    const late = await $.ui.mount({ ...BAND, surface })
    expect(await late.find({ type: 'Text', text: /^120k tokens read again$/ })).toBeDefined()
    await late.unmount()
  }
})

test('counts only text that was paid twice as waste', async ($, on) => {
  let now = NOW
  on('clock.now', () => ({ value: now }))
  on('session.usage', () => ({ value: USAGE as never }))
  let usage = {}
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: usage as never }
  })
  const step = async (cacheRead: number, cacheWrite: number, agentId?: string) => {
    usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, ephemeral_1h_input_tokens: cacheWrite, ephemeral_5m_input_tokens: 0, model: 'claude-opus-5-6' }
    for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-6', messageCount: 1, ...(agentId ? { agentId } : {}) })) void _
  }
  const shows = async (text: RegExp) => {
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const found = await ui.find({ type: 'Text', text })
    await ui.unmount()
    return found !== undefined
  }
  await step(0, 100_000) // new text
  await step(0, 50_000, 'a') // a subagent's own first request
  await step(100_000, 20_000) // more new text
  await step(10_000, 20_000) // cut by /compact
  expect(await shows(/^0%$/)).toBe(true)

  await step(30_000, 90_000)
  now += 2 * 3_600_000
  await step(0, 120_000) // 120k read again after two hours
  // Writes 400k at $8 and reads 140k at $0.20 per million = $3.228; the last 120k would have cost $0.024.
  expect(await shows(/^29%$/)).toBe(true)
  expect(await shows(/^a long break$/)).toBe(true)
  expect(await shows(/^once$/)).toBe(true)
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
  expect(argv.slice(2)).toEqual(['open', '--lang', 'en', '--', '/repo; rm -rf x'])
  expect(filled).toMatch(/^\/compact /)
  await ui.unmount()
})
