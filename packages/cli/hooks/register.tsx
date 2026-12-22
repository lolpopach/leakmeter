import { atom, read, update } from 'claude-code'
import type { PromptCacheMissCause, Register } from 'claude-code'

import { costUsd, wasteOf } from '../src/waste.mjs'
import type { Cause, Session } from '../types'

const EMPTY: Session = { cost: 0, causes: {}, latest: {} }

const session = atom({ plugin: 'leakmeter', key: 'session' } as const, EMPTY)
const isSmall = atom({ plugin: 'leakmeter', key: 'isSmall' } as const, false)

type Cell = { key: string; label: string; value: string; sub: string; isWarning?: boolean }

/** Claude Code knows better than the token counts what changed. */
const KNOWN: Partial<Record<PromptCacheMissCause, Cause>> = {
  tools_changed: 'tools',
  effort_changed: 'effort',
  system_prompt_changed: 'instructions',
}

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
  const share = (n: number) => (n > 0 && n < 1 ? L('1% 미만', 'under 1%') : `${Math.round(n)}%`)

  on('session.start', async ($, e, next) => {
    // The countdown moves without anything else happening. A reload stops this timer and starts a new one.
    $.clock.every(60_000, () => $.ui.invalidate('ui.render'))
    return next(e)
  }).catch(($, e, next) => next(e))

  // /clear and /resume go on with another conversation.
  on('session.end', async ($, e, next) => {
    await update($, session, () => EMPTY)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const step = yield* next(e)
    const u = step.usage
    if (u) {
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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const [s, small, usage, now] = await Promise.all([read($, session), read($, isSmall), $.session.usage(), $.clock.now()])
    const causes = Object.entries(s.causes).sort((a, b) => b[1].usd - a[1].usd) as [Cause, { usd: number; times: number }][]
    const wasted = causes.reduce((n, [, c]) => n + c.usd, 0)
    const percent = s.cost > 0 ? (wasted / s.cost) * 100 : 0
    const top = causes[0]

    const cells: Cell[] = [
      {
        key: 'wasted',
        label: L('이 대화에서 낭비', 'Wasted in this session'),
        value: s.cost === 0 ? '--' : share(percent),
        sub: wasted > 0 ? L('같은 내용을 또 읽느라 씀', 'spent on reading the same text again') : L('아직 낭비 없음', 'nothing so far'),
        isWarning: percent >= 10,
      },
    ]
    if (top) {
      const [cause, { times }] = top
      cells.push({
        key: 'why',
        label: L('가장 큰 원인', 'Main reason'),
        value: CAUSES[cause],
        sub: L(`${times}번`, times === 1 ? 'once' : `${times} times`),
      })
    }

    const cache = usage.promptCache
    // Little to read again: nothing worth a warning.
    if (cache?.recacheTokens !== undefined && cache.recacheTokens >= 5_000) {
      const left = cache.isWarm && cache.expiresAt !== undefined ? cache.expiresAt - now : 0
      const size = L(`${Math.round(cache.recacheTokens / 1000)}k 토큰`, `${Math.round(cache.recacheTokens / 1000)}k tokens`)
      cells.push(
        left > 0
          ? {
              key: 'next',
              label: L('이만큼 더 쉬면 낭비', 'Waste starts after a break of'),
              value: span(left),
              sub: L('오래 비울 거면 먼저 /compact', 'leaving for longer? /compact first'),
              isWarning: left <= (cache.ttl === '1h' ? 5 : 1) * 60_000,
            }
          : {
              key: 'next',
              label: L('지금 이어서 쓰면', 'If you go on now'),
              value: L(`${size} 다시 읽음`, `${size} read again`),
              sub: L('새 주제면 /clear가 더 아껴요', 'new topic? /clear is cheaper'),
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
    // Only fills the box: compacting loses details, so the person sends it.
    const compact = () => $.prompt.fill({ text: L('/compact 꼭 지킬 값은 남겨 줘', '/compact keep exact values and decisions') })
    const toggle = () => update($, isSmall, x => !x)

    const buttons = [
      <Button key="report" plain label={L('자세히', 'Report')} onPress={openReport} />,
      <Button key="compact" plain label="/compact" onPress={compact} />,
      <Button key="size" plain label={small ? L('펼치기', 'More') : L('줄이기', 'Less')} onPress={toggle} />,
    ]

    const mine = small ? (
      <Box key="leakmeter" flexDirection="row" alignItems="center" gap={2} width={width}>
        {cells
          .filter(c => c.key !== 'why')
          .map(c => (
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
