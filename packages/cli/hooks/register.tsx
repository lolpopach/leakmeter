import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptCacheMissCause, Register, SessionMessage } from 'claude-code'

import { costUsd, wasteOf } from '../src/waste.mjs'
import type { Cause, Session } from '../types'

const EMPTY: Session = { cost: 0, causes: {}, latest: {} }

const session = atom({ plugin: 'leakmeter', key: 'session' } as const, EMPTY)
const isSmall = atom({ plugin: 'leakmeter', key: 'isSmall' } as const, false)
const isNewTopic = atom({ plugin: 'leakmeter', key: 'isNewTopic' } as const, false)

type Cell = { key: string; label: string; value: string; sub: string; isWarning?: boolean }

/** Claude Code knows better than the token counts what changed. */
const KNOWN: Partial<Record<PromptCacheMissCause, Cause>> = {
  tools_changed: 'tools',
  effort_changed: 'effort',
  system_prompt_changed: 'instructions',
}

/** English words, and pairs of letters for Korean, where endings change with every use. */
const wordsOf = (text: string) => {
  const found = new Set<string>()
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9_-]{2,}|[가-힣]{2,}/g) ?? []) {
    if (word < '가') found.add(word)
    else for (let i = 0; i + 2 <= word.length; i++) found.add(word.slice(i, i + 2))
  }
  return found
}

// Below this, summing up or starting over saves little (levers.mjs uses the same limit).
const LONG = 120_000

// What this conversation has been about. Stays in memory: nothing is stored or sent.
let known = new Set<string>()
let isKnownStale = true
let draft = ''

const learn = (messages: readonly SessionMessage[]) => {
  for (const m of messages) for (const word of wordsOf(m.text)) known.add(word)
}

/** Only compares words. On the author's logs it missed 4 in 10 changes of topic and was wrong on 7% of longer prompts, so it only suggests. */
const looksNew = async ($: EngineInterface, text: string) => {
  const words = text.startsWith('/') ? new Set<string>() : wordsOf(text.slice(0, 2_000))
  if (words.size < 20 || ((await $.session.usage()).context.tokens ?? 0) < LONG) return false
  if (isKnownStale) {
    isKnownStale = false
    const messages = await $.session.messages()
    learn(messages)
  }
  return known.size > 0 && [...words].filter(w => !known.has(w)).length >= words.size / 2
}

const checkTopic = async ($: EngineInterface, text: string) => {
  draft = text
  const isNew = await looksNew($, text)
  if (draft === text && (await read($, isNewTopic)) !== isNew) await update($, isNewTopic, () => isNew)
}

/** T3 Code and `--resume` go on with a conversation in a new process, often after the very break that wastes the most. */
const restore = async ($: EngineInterface) => {
  if ((await read($, session)).cost > 0) return
  const saved = (await $.store.get(await $.session.id())) as Session | undefined
  if (saved) await update($, session, s => (s.cost > 0 ? s : saved))
}

const save = async ($: EngineInterface) => {
  const s = await read($, session)
  if (s.cost === 0) return
  // Subagents don't outlive the process.
  await $.store.set(await $.session.id(), { ...s, latest: s.latest.main ? { main: s.latest.main } : {} })
  for (const old of (await $.store.keys()).slice(0, -100)) await $.store.delete(old)
}

/** What was wasted, in percent, with the main reason first. */
const wasteIn = (s: Session) => {
  const causes = Object.entries(s.causes).sort((a, b) => b[1].usd - a[1].usd) as [Cause, { usd: number; times: number }][]
  const wasted = causes.reduce((n, [, c]) => n + c.usd, 0)
  return { percent: s.cost > 0 ? (wasted / s.cost) * 100 : 0, top: causes[0] }
}

const lengthOf = (tokens: number, window: number) =>
  // 300k cut the most in replays of real logs without summing up too often; a small window fills up first.
  tokens >= Math.min(300_000, window * 0.7) ? 'tooLong' : tokens >= Math.min(LONG, window * 0.5) ? 'long' : 'light'

export const register: Register = (on, options) => {
  const isKorean = options.language === 'ko'
  const L = (ko: string, en: string) => (isKorean ? ko : en)
  const CAUSES: Record<Cause, string> = {
    break: L('오래 쉼', 'a long break'),
    model: L('모델을 바꿈', 'the model was switched'),
    tools: L('도구 목록이 바뀜', 'the tool list changed'),
    effort: L('생각 강도를 바꿈', 'the effort level changed'),
    instructions: L('지침이 바뀜', 'the instructions changed'),
    changed: L('대화 앞부분이 바뀜', 'something earlier changed'),
  }
  const span = (ms: number) => {
    const minutes = Math.max(1, Math.floor(ms / 60_000))
    return L(`${minutes}분`, `${minutes} min`)
  }
  const k = (n: number) => L(`${Math.round(n / 1000)}k 토큰`, `${Math.round(n / 1000)}k tokens`)
  const VERDICT = {
    light: L('가벼워요', 'Light'),
    long: L('아직 괜찮아요', 'Still fine'),
    tooLong: L('지금 정리하면 좋아요', 'Good time to compact'),
  }
  const share = (n: number) => (n > 0 && n < 1 ? L('1% 미만', 'under 1%') : `${Math.round(n)}%`)

  on('session.start', async ($, e, next) => {
    // The countdown moves without anything else happening. A reload stops this timer and starts a new one.
    $.clock.every(60_000, () => $.ui.invalidate('ui.render'))
    await restore($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // /clear and /resume go on with another conversation.
  on('session.end', async ($, e, next) => {
    await update($, session, () => EMPTY)
    await update($, isNewTopic, () => false)
    known = new Set()
    isKnownStale = true
    return next(e)
  }).catch(($, e, next) => next(e))

  // A summary drops words that were talked about, so keep them first.
  on('session.compact', async ($, e, next) => {
    if (e.agentId === undefined) learn(e.messages)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    isKnownStale = true
    if (e.agentId === undefined) await save($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Typing never waits for the check.
  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    if (box.text !== draft) void checkTopic($, box.text).catch(() => undefined)
    return box
  }).catch(($, e, next) => next(e))

  on('prompt.change', async ($, e, next) => {
    if (e.text !== draft) void checkTopic($, e.text).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const step = yield* next(e)
    const u = step.usage
    if (u) {
      await restore($).catch(() => undefined)
      const id = e.agentId ?? 'main'
      const eph1h = u.ephemeral_1h_input_tokens ?? 0
      const turn = {
        ts: await $.clock.now(),
        model: u.model,
        uncachedInput: u.input_tokens,
        cacheRead: u.cache_read_input_tokens,
        cacheWrite: u.cache_creation_input_tokens,
        eph5m: u.cache_creation_input_tokens - eph1h,
        eph1h,
        output: u.output_tokens,
      }
      const known = e.agentId === undefined ? (await $.session.usage()).promptCache?.lastMissCauses?.map(c => KNOWN[c]).find(c => c !== undefined) : undefined
      await update($, session, s => {
        const before = s.latest[id]
        const waste = before ? wasteOf(before, turn) : null
        const counted = { ...s, cost: s.cost + costUsd(turn), latest: { ...s.latest, [id]: turn } }
        if (!waste) return counted
        const cause = waste.reason === 'changed' ? (known ?? 'changed') : waste.reason
        const old = s.causes[cause] ?? { usd: 0, times: 0 }
        return { ...counted, causes: { ...s.causes, [cause]: { usd: old.usd + waste.usd, times: old.times + 1 } } }
      })
    }
    return step
  })

  // T3 Code draws no panel, but shows what a UserPromptSubmit command says. That command (hooks.json) runs beneath
  // this hook and prints the variable.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    if ((await $.env.get('T3CODE_THREAD_ID')) === undefined || (await $.session.surfaces()).length > 0) return next(e)
    await restore($).catch(() => undefined)
    const [s, usage, isNew] = await Promise.all([read($, session), $.session.usage(), looksNew($, e.prompt)])
    const { tokens, window } = usage.context
    if (!tokens) return next(e)
    const length = lengthOf(tokens, window)
    const verdict = isNew
      ? L('새 주제 같아요. 새 스레드가 나아요', 'this looks like a new topic; a new thread is cheaper')
      : VERDICT[length] + (length === 'tooLong' ? ' (/compact)' : '')
    const parts = [`${L('대화 길이', 'conversation')} ${k(tokens)}: ${verdict}`]
    if (s.cost > 0) parts.push(`${L('이 대화에서 낭비', 'wasted')} ${share(wasteIn(s).percent)}`)
    await $.env.set('LEAKMETER_NOTICE', JSON.stringify({ systemMessage: `Leakmeter · ${parts.join(' · ')}` }))
    try {
      return await next(e)
    } finally {
      await $.env.set('LEAKMETER_NOTICE', undefined)
    }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const [s, small, isNew, usage, now] = await Promise.all([read($, session), read($, isSmall), read($, isNewTopic), $.session.usage(), $.clock.now()])
    const { percent, top } = wasteIn(s)

    const cells: Cell[] = [
      {
        key: 'wasted',
        label: L('이 대화에서 낭비', 'Wasted in this session'),
        value: s.cost === 0 ? '--' : share(percent),
        sub: top
          ? L(`주로 ${CAUSES[top[0]]} (${top[1].times}번)`, `mostly ${CAUSES[top[0]]} (${top[1].times}x)`)
          : L('아직 낭비 없음', 'nothing so far'),
        isWarning: percent >= 10,
      },
    ]

    const tokens = usage.context.tokens ?? 0
    const length = lengthOf(tokens, usage.context.window)
    if (tokens > 0) {
      cells.push({
        key: 'length',
        label: L(`대화 길이 ${k(tokens)}`, `Conversation: ${k(tokens)}`),
        ...(isNew
          ? {
              value: L('새 주제 같아요', 'Looks like a new topic'),
              sub: L('새 대화가 나아요. 이건 남아요', 'a new chat is cheaper; this one is kept'),
              isWarning: true,
            }
          : {
              value: VERDICT[length],
              sub: {
                light: L('정리할 필요 없어요', 'no need to compact'),
                long: L('오래 쉴 거면 먼저 정리하세요', 'compact before a long break'),
                tooLong: L('길수록 답마다 더 많이 써요', 'every answer rereads all of it'),
              }[length],
              isWarning: length === 'tooLong',
            }),
      })
    }

    const cache = usage.promptCache
    // Little to read again: nothing worth a warning.
    if (cache?.recacheTokens !== undefined && cache.recacheTokens >= 5_000) {
      const left = cache.isWarm && cache.expiresAt !== undefined ? cache.expiresAt - now : 0
      cells.push(
        left > 0
          ? {
              key: 'next',
              label: L('이만큼 더 쉬면 낭비', 'Waste starts after a break of'),
              value: span(left),
              sub: L('그 안에 이어 쓰면 아껴요', 'go on before that to save'),
              isWarning: left <= (cache.ttl === '1h' ? 5 : 1) * 60_000,
            }
          : {
              key: 'next',
              label: L('지금 이어서 쓰면', 'If you go on now'),
              value: L(`${k(cache.recacheTokens)} 다시 읽음`, `${k(cache.recacheTokens)} read again`),
              sub: L('새 주제면 새 대화가 더 아껴요', 'new topic? a new chat is cheaper'),
              isWarning: true,
            },
      )
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const width = isTerminal ? e.props.bodyColumns : undefined

    const openReport = async () => {
      // The CLI ships in this plugin's own folder. `cwd` keeps Windows from picking up a `node.exe` of the project.
      const ran = await $.process
        .run(['node', `${$.plugin.root}/bin/leakmeter.mjs`, 'open', '--lang', isKorean ? 'ko' : 'en', '--', await $.session.cwd()], { cwd: $.plugin.root, timeoutMs: 120_000 })
        .catch(() => undefined)
      if (ran?.exitCode !== 0) $.ui.toast(L('화면을 열지 못했어요. Node.js 22 이상이 필요해요.', 'Could not open the report. It needs Node.js 22 or newer.'))
    }
    const compact = () =>
      $.session
        .compact({ instructions: L('꼭 지킬 값과 결정은 그대로 남겨 줘', 'keep exact values and decisions') })
        .catch(() => $.ui.toast(L('답이 끝난 뒤에 다시 누르거나 /compact를 입력하세요.', 'Press it again after the answer, or type /compact.')))
    // What /clear does, except that what was typed moves along.
    const startNew = async () => {
      const { text } = await $.prompt.read()
      const loaded = await $.session.load({ messages: [] }).catch(() => undefined)
      if (loaded?.id === undefined) $.ui.toast(L('새 대화를 직접 열어 주세요. 이 대화는 그대로 남아요.', 'Open a new chat yourself. This one stays as it is.'))
      else if (text) await $.prompt.fill({ text })
    }
    const toggle = () => update($, isSmall, x => !x)

    const buttons = [
      <Button key="report" plain label={L('자세히', 'Report')} onPress={openReport} />,
      ...(isNew ? [<Button key="new" plain label={L('새 대화로', 'New chat')} onPress={startNew} />] : []),
      ...(length !== 'light' ? [<Button key="compact" plain label={L('대화 정리', 'Compact')} onPress={compact} />] : []),
      <Button key="size" plain label={small ? L('펼치기', 'More') : L('줄이기', 'Less')} onPress={toggle} />,
    ]

    const mine = small ? (
      <Box key="leakmeter" flexDirection="row" alignItems="center" gap={2} width={width}>
        {cells.map(c => (
          <Text key={c.key} color={c.isWarning ? 'warning' : undefined} wrap="truncate-end">
            <Text dimColor>{c.label}</Text> {c.value}
          </Text>
        ))}
        <Box flexGrow={1} />
        {buttons}
      </Box>
    ) : (
      <Box key="leakmeter" flexDirection="column" width={width} gap={isTerminal ? 0 : 1}>
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Text bold>Leakmeter</Text>
          <Box flexGrow={1} />
          {buttons}
        </Box>
        <Box flexDirection="row" gap={2}>
          {cells.map(c => (
            <Box
              key={c.key}
              flexDirection="column"
              // Equal columns, less what the gaps between them take.
              width={width === undefined ? `${Math.floor(100 / cells.length) - 2}%` : Math.max(10, Math.floor(width / cells.length) - 2)}
            >
              <Text dimColor>{c.label}</Text>
              <Text bold color={c.isWarning ? 'warning' : undefined}>
                {c.value}
              </Text>
              <Text dimColor wrap="truncate-end">
                {c.sub}
              </Text>
            </Box>
          ))}
        </Box>
      </Box>
    )

    // Other plugins and the engine draw here too.
    const below = await next(e).catch(() => undefined)
    return below ? (
      <Box flexDirection="column">
        {mine}
        {below}
      </Box>
    ) : (
      mine
    )
  }).catch(($, e, next) => next(e))
}
