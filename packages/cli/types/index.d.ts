export type Cause = 'break' | 'model' | 'tools' | 'effort' | 'instructions' | 'changed'
/** One request, in the shape `src/waste.mjs` reads. */
export type Turn = { ts: number; model: string; uncachedInput: number; cacheRead: number; cacheWrite: number; eph5m: number; eph1h: number; output: number }
export type Session = {
  /** At API prices. Only shares of it are shown. */
  cost: number
  causes: Partial<Record<Cause, { usd: number; times: number }>>
  /** The latest request of the main conversation and of each subagent. */
  latest: Record<string, Turn>
}

declare module 'claude-code' {
  interface PluginState {
    leakmeter: { session: Session; isSmall: boolean; isNewTopic: boolean }
  }
}
