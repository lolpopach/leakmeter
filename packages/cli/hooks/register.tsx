import { atom, read, update } from 'claude-code'
import type { PromptCacheMissCause, Register } from 'claude-code'

import type { Hits, Session } from '../types'

const MIN_REQUESTS = 5 // the same minimum as `leakmeter report`
const SOON_MS = { '5m': 60_000, '1h': 5 * 60_000 }
const NONE: Hits = { read: 0, total: 0, requests: 0 }
const EMPTY: Session = { main: NONE, sub: NONE, started: [] }

const session = atom({ plugin: 'leakmeter', key: 'session' } as const, EMPTY)
const isSmall = atom({ plugin: 'leakmeter', key: 'isSmall' } as const, false)

type Cell = { key: string; label: string; value: string; sub: string; level?: number; isWarning?: boolean }

const LIMITS: Record<string, string> = { five_hour: '5h limit', seven_day: '7d limit' }

const CAUSES: Partial<Record<PromptCacheMissCause, string>> = {
  ttl_expired_5m: 'a break over 5 minutes',
  ttl_expired_1h: 'a break over an hour',
  tools_changed: 'the tool list changed',
  model_changed: 'the model changed',
  effort_changed: 'the effort level changed',
  system_prompt_changed: 'the instructions changed',
  messages_rewritten: 'the conversation was rewritten',
  likely_server_side: 'probably the server',
}

/** 47m, 2h 10m, 4d 3h */
function span(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const rate = (h: Hits) => (h.requests < MIN_REQUESTS || h.total === 0 ? undefined : (h.read / h.total) * 100)
const percent = (n: number) => `${Math.round(n)}%`

export const register: Register = on => {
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
      const total = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
      await update($, session, s => {
        // Nothing can be cached yet on a first request, so it says nothing about leaks.
        if (!s.started.includes(id)) return { ...s, started: [...s.started, id] }
        const kind = e.agentId === undefined ? 'main' : 'sub'
        const h = s[kind]
        return { ...s, [kind]: { read: h.read + u.cache_read_input_tokens, total: h.total + total, requests: h.requests + 1 } }
      })
    }
    return step
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const [s, small, usage, now] = await Promise.all([read($, session), read($, isSmall), $.session.usage(), $.clock.now()])
    const cells: Cell[] = []

    for (const w of usage.rateLimits) {
      const label = LIMITS[w.kind]
      const left = w.resetsAt === undefined ? undefined : Date.parse(w.resetsAt) - now
      // A window that has reset since says nothing about now.
      if (label === undefined || (left !== undefined && left <= 0)) continue
      cells.push({
        key: w.kind,
        label,
        value: percent(w.percentUsed),
        sub: left === undefined ? '' : `resets in ${span(left)}`,
        level: w.percentUsed,
        isWarning: w.percentUsed >= 80,
      })
    }

    const main = rate(s.main)
    const sub = rate(s.sub)
    cells.push({
      key: 'cache',
      label: 'from cache',
      value: main === undefined ? '--' : percent(main),
      sub: sub !== undefined ? `subagents ${percent(sub)}` : main === undefined ? 'measuring' : 'this session',
      level: main,
    })

    const cache = usage.promptCache
    if (cache) {
      const left = cache.isWarm && cache.expiresAt !== undefined ? cache.expiresAt - now : 0
      const again = cache.recacheTokens === undefined ? '' : `${Math.round(cache.recacheTokens / 1000)}k tokens`
      const cause = cache.lastMissCauses?.map(c => CAUSES[c]).find(c => c !== undefined)
      cells.push({
        key: 'expires',
        label: 'cache expires',
        value: left > 0 ? `in ${span(left)}` : 'expired',
        sub: cause ? `last miss: ${cause}` : again ? `then ${again} are paid again` : '',
        isWarning: left <= SOON_MS[cache.ttl],
      })
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const width = isTerminal ? e.props.bodyColumns : undefined

    const openReport = async () => {
      // The CLI ships in this plugin's own folder. `cwd` keeps Windows from picking up a `node.exe` of the project.
      const ran = await $.process
        .run(['node', `${$.plugin.root}/bin/leakmeter.mjs`, 'open', '--', await $.session.cwd()], { cwd: $.plugin.root, timeoutMs: 120_000 })
        .catch(() => undefined)
      if (ran?.exitCode !== 0) $.ui.toast('Could not open the report. It needs Node.js 22 or newer.')
    }
    // Only fills the box: compacting loses details, so the person sends it.
    const compact = () => $.prompt.fill({ text: '/compact keep exact values and decisions' })
    const toggle = () => update($, isSmall, x => !x)

    const buttons = [
      <Button key="report" plain label="Report" onPress={openReport} />,
      <Button key="compact" plain label="/compact" onPress={compact} />,
      <Button key="size" plain label={small ? 'More' : 'Less'} onPress={toggle} />,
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
              {!isTerminal && c.level !== undefined && (
                <Box backgroundColor="promptBorder" height={0.3} width="100%">
                  <Box backgroundColor={c.isWarning ? 'warning' : 'suggestion'} height={0.3} width={`${Math.min(100, Math.round(c.level))}%`} />
                </Box>
              )}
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
