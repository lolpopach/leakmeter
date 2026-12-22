import { expect, test } from 'claude-code/testing'

const NOW = Date.UTC(2026, 0, 1)
const BAND = {
  plugin: 'leakmeter',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const USAGE = {
  startedAt: NOW,
  context: { window: 1_000_000, tokens: 150_000 },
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
  expect(await shows(/^mostly a long break \(1x\)$/)).toBe(true)
})

test('Report runs the CLI of this plugin, and Compact runs only when pressed', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: USAGE as never }))
  on('session.cwd', () => ({ value: '/repo; rm -rf x' }))
  let argv: readonly string[] = []
  let compacted = 0
  on('process.run', (_, e) => {
    argv = e.argv
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.compact', () => {
    compacted++
    return { skip: 'test' }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'report' })
  expect(argv[1]).toMatch(/bin\/leakmeter\.mjs$/)
  expect(argv.slice(2)).toEqual(['open', '--lang', 'en', '--', '/repo; rm -rf x'])
  expect(compacted).toBe(0)
  await ui.press({ key: 'compact' })
  expect(compacted).toBe(1)
  await ui.unmount()
})

test('says when to compact, by the length and the size of the window', async ($, on) => {
  let context = {}
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: { ...USAGE, context } as never }))
  for (const [tokens, window, verdict, hasButton] of [
    [40_000, 1_000_000, /^Light$/, false],
    [200_000, 1_000_000, /^Still fine$/, true],
    [300_000, 1_000_000, /^Good time to compact$/, true],
    [145_000, 200_000, /^Good time to compact$/, true],
  ] as const) {
    context = { tokens, window }
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: verdict })).toBeDefined()
    expect((await ui.find({ key: 'compact' })) !== undefined).toBe(hasButton)
    await ui.unmount()
  }
})

test('suggests a new chat for a new topic, and leaves the draft alone when it cannot open one', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: USAGE as never }))
  const about = 'the panel above the prompt shows wasted tokens cache breaks compact button report page session length plugin validate tests release version publish'
  on('session.messages', () => ({ value: [{ role: 'user', text: about, toolUses: [] }] as never }))
  const other = 'plan our summer holiday in portugal with cheap flights hotels near beaches museums restaurants surfing lessons rental cars and three rainy day ideas for small children'
  on('prompt.read', () => ({ value: { text: other, cursor: 0 } }))
  let loaded: unknown
  let filled = ''
  on('session.load', (_, e) => {
    loaded = e.messages
    return { skip: 'test' }
  })
  let toast = ''
  on('ui.toast', (_, e) => {
    toast = e.text
    return { value: undefined }
  })
  on('prompt.change', (_, e) => ({ text: e.text }))
  on('prompt.fill', (_, e) => {
    filled = e.text
    return { isFilled: true }
  })
  const type = async (text: string) => {
    // The engine raises this event; no plugin does, so the types leave it off `$`.
    await ($.prompt as unknown as { change(e: object): Promise<unknown> }).change({ text, cursor: text.length, origin: { kind: 'engine' } })
    // The check runs beside the event, never in its way.
    for (let i = 0; i < 100; i++) await Promise.resolve()
  }
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await type(`${about} please`)
  expect(await ui.find({ key: 'new' })).toBeUndefined()
  await type(other)
  expect(await ui.find({ type: 'Text', text: /^Looks like a new topic$/ })).toBeDefined()
  await ui.press({ key: 'new' })
  expect(loaded).toEqual([])
  expect(filled).toBe('')
  expect(toast).toMatch(/This one stays as it is/)
  await type('')
  expect(await ui.find({ key: 'new' })).toBeUndefined()
  await ui.unmount()
})

test('in T3 Code, hands one line to the prompt hook, with what was wasted before a restart', async ($, on) => {
  let thread: string | undefined = 'x'
  let notice: string | undefined
  let heard: string | undefined
  on('session.usage', () => ({ value: { ...USAGE, context: { window: 1_000_000, tokens: 320_000 } } as never }))
  on('session.id', () => ({ value: 'a' }))
  on('session.surfaces', () => ({ value: [] }))
  on('store.get', () => ({ value: { cost: 10, causes: { break: { usd: 2, times: 1 } }, latest: {} } }))
  on('env.get', () => ({ value: thread }))
  on('env.set', (_, e) => {
    notice = e.value
    return { value: {} }
  })
  on('classic.UserPromptSubmit', () => {
    heard = notice
    return {}
  })
  const submit = () => $.classic.UserPromptSubmit({ prompt: 'hi', hook_event_name: 'UserPromptSubmit', session_id: 'a', transcript_path: '', cwd: '/' } as never)
  await submit()
  expect(JSON.parse(heard ?? '{}').systemMessage).toBe('Leakmeter · conversation 320k tokens: Good time to compact (/compact) · wasted 20%')
  expect(notice).toBeUndefined()
  thread = undefined
  await submit()
  expect(heard).toBeUndefined()
})
