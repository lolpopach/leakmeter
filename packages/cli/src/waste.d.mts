export interface Turn {
  ts: number;
  model: string;
  provider?: string;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  eph5m: number;
  eph1h: number;
  output: number;
}
export type WasteReason = "break" | "model" | "changed";
export function contextOf(t: Turn): number;
export function isAnthropic(t: Turn): boolean;
export function writeMultOf(t: Turn): number;
export function costUsd(t: Turn, model?: string): number;
export function wasteOf(prev: Turn, t: Turn): { usd: number; reason: WasteReason } | null;
