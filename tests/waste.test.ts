import { expect, it } from "vitest";
import { wasteOf } from "../packages/cli/src/waste.mjs";

const MIN = 60_000;
const turn = (minutes: number, cacheRead: number, cacheWrite: number, over = {}) => ({
  ts: minutes * MIN, model: "claude-opus-5-6", uncachedInput: 0, cacheRead, cacheWrite, eph5m: 0, eph1h: cacheWrite, output: 0, ...over,
});

it("counts only what was read before and paid for again", () => {
  const before = turn(0, 80_000, 20_000);
  // 100k of the 130k was read before: written again at $8 instead of read at $0.20 per million.
  expect(wasteOf(before, turn(90, 0, 130_000))).toEqual({ usd: expect.closeTo(0.78, 6), reason: "break" });
  expect(wasteOf(before, turn(10, 0, 130_000))?.reason).toBe("changed");
  expect(wasteOf(before, turn(90, 0, 130_000, { model: "claude-sonnet-5-6" }))?.reason).toBe("model");
  expect(wasteOf(before, turn(10, 100_000, 30_000))).toBeNull(); // new text
  expect(wasteOf(before, turn(90, 0, 40_000))).toBeNull(); // cut by /compact
});

it("handles agents that do not log cache writes", () => {
  const codex = { provider: "openai", model: "gpt-5.5", eph1h: 0 };
  const w = wasteOf(turn(0, 90_000, 0, { ...codex, uncachedInput: 10_000 }), turn(90, 0, 0, { ...codex, uncachedInput: 110_000 }));
  expect(w?.reason).toBe("break");
  expect(w!.usd).toBeGreaterThan(0);
});
