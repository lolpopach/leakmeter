// Child process for apply-safety.test.ts: dies at the Nth disk write; exits 42 when there were fewer.
import fs from "node:fs";

const [, , op, repo, home, n] = process.argv;
const { applyRemediationPlan, undoGlobalFixes } = await import("../../packages/cli/src/remediate.mjs");
const { undoLastDiet } = await import("../../packages/cli/src/applyDiet.mjs");
let count = 0;
for (const name of ["writeFileSync", "renameSync", "copyFileSync", "unlinkSync"]) {
  const original = fs[name];
  fs[name] = (...args) => {
    if (++count === Number(n)) {
      if (name === "writeFileSync") original(args[0], String(args[1]).slice(0, 20));
      process.kill(process.pid, "SIGKILL");
    }
    return original(...args);
  };
}
if (op === "undo") {
  undoLastDiet(repo);
  undoGlobalFixes(home);
} else {
  applyRemediationPlan(repo, { homeDir: home, global: true, ghLogin: { ghPath: "/usr/bin/gh", token: `gho_${"A".repeat(30)}` }, pruneUnusedSkills: true });
}
process.exit(42);
