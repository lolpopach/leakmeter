/** Input tokens of one kind of conversation, without the first request of each. */
export type Hits = { read: number; total: number; requests: number }
export type Session = { main: Hits; sub: Hits; started: string[] }

declare module 'claude-code' {
  interface PluginState {
    leakmeter: { session: Session; isSmall: boolean }
  }
}
