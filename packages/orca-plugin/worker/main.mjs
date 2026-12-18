import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ALLOWED_AGENTS = new Set(["all", "claude", "codex", "opencode"]);
const EXEC_TIMEOUT_MS = 20_000;
const EXEC_MAX_BUFFER = 8 * 1024 * 1024;

function anonymizePath(rawPath, homeDir = os.homedir()) {
  if (!rawPath || typeof rawPath !== "string") return null;
  let out = rawPath.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  if (homeDir) {
    const normHome = homeDir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normHome && (out === normHome || out.startsWith(`${normHome}/`))) {
      out = `~${out.slice(normHome.length)}`;
    }
  }
  return out
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\/Users\/[^/\s"'`]+/g, "~");
}

function candidateLeakmeterBins() {
  const bins = ["leakmeter"];
  const home = os.homedir();
  const extra = [
    path.join(home, ".local", "bin", "leakmeter"),
    "/opt/homebrew/bin/leakmeter",
    "/usr/local/bin/leakmeter",
  ];
  for (const p of extra) {
    if (fs.existsSync(p)) bins.push(p);
  }
  return bins;
}

function runLeakmeterJson(args, { signal } = {}) {
  const candidates = candidateLeakmeterBins();

  const tryBin = (idx) =>
    new Promise((resolve, reject) => {
      const bin = candidates[idx];
      const child = execFile(
        bin,
        args,
        {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: EXEC_MAX_BUFFER,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          if (err) {
            if (err.code === "ENOENT" && idx + 1 < candidates.length) {
              resolve(tryBin(idx + 1));
              return;
            }
            const wrapped = new Error(
              err.code === "ENOENT"
                ? "leakmeter CLI not found on PATH"
                : `leakmeter exited with error: ${(stderr || err.message || "").slice(0, 200)}`,
            );
            wrapped.errorCode = err.code === "ENOENT" ? "cli_missing" : "cli_failed";
            reject(wrapped);
            return;
          }
          try {
            resolve({ parsed: JSON.parse(stdout), bin });
          } catch {
            const wrapped = new Error("leakmeter report --json returned invalid JSON");
            wrapped.errorCode = "invalid_json";
            reject(wrapped);
          }
        },
      );

      if (signal) {
        if (signal.aborted) {
          child.kill("SIGTERM");
          return;
        }
        const onAbort = () => child.kill("SIGTERM");
        signal.addEventListener("abort", onAbort, { once: true });
        child.once("exit", () => signal.removeEventListener("abort", onAbort));
      }
    });

  return tryBin(0);
}

async function readOrcaContext(orca) {
  const homeDir = os.homedir();
  let focused = null;
  let workspaces = [];
  let agents = [];

  try {
    if (orca.host.has("workspace.readContext")) {
      const ctx = await orca.host.call("workspace.readContext", {});
      if (ctx) {
        focused = {
          workspaceId: ctx.workspaceId ?? null,
          branch: ctx.branch ?? null,
          displayName: ctx.displayName ?? null,
        };
      }
    }
  } catch {
    // capability not granted or no focused workspace
  }

  try {
    if (orca.host.has("workspace.list")) {
      const res = await orca.host.call("workspace.list", {});
      if (Array.isArray(res?.workspaces)) {
        workspaces = res.workspaces.map((w) => ({
          id: w.id,
          kind: w.kind,
          name: w.name,
          project: w.project ?? null,
          pathAnon: anonymizePath(w.path, homeDir),
          rawPath: w.path,
          branch: w.branch ?? null,
          isFocused: Boolean(focused?.workspaceId && w.id === focused.workspaceId),
        }));
      }
    }
  } catch {
    // workspace.list unavailable on older Orca (<1.4.251) or unconsented
  }

  try {
    if (orca.host.has("agents.list")) {
      const res = await orca.host.call("agents.list", {});
      if (Array.isArray(res?.agents)) {
        agents = res.agents.map((a) => ({
          agent: a.agent ?? null,
          state: a.state ?? null,
          title: a.title ?? null,
        }));
      }
    }
  } catch {
    // agent:read not granted or unavailable
  }

  return { focused, workspaces, agents };
}

function enrichReportWithOrca(report, ctx) {
  const byAnonPath = new Map();
  for (const ws of ctx.workspaces) {
    if (ws.pathAnon) byAnonPath.set(ws.pathAnon, ws);
  }

  const activeAgentKinds = Array.from(
    new Set(
      ctx.agents
        .filter((a) => a.state === "working" || a.state === "blocked" || a.state === "waiting")
        .map((a) => String(a.agent || "").toLowerCase())
        .filter(Boolean),
    ),
  );

  const worktrees = Array.isArray(report?.worktrees)
    ? report.worktrees.map((wt) => {
        const match = wt.path ? byAnonPath.get(wt.path) : null;
        return {
          ...wt,
          branch: match?.branch ?? null,
          orcaName: match?.name ?? null,
          isFocused: Boolean(match?.isFocused || wt.isCurrent),
          activeAgents: match?.isFocused ? activeAgentKinds : [],
        };
      })
    : [];

  return {
    ...report,
    worktrees,
  };
}

/**
 * Orca plugin worker entrypoint (runs as plain Node ES module).
 * Connects the sandboxed panel to the local `leakmeter report --json` CLI
 * via `orca.panels.handle('leakmeter.report', ...)`.
 */
export default function activate(orca) {
  orca.panels.handle("leakmeter.report", async (input = {}, { signal } = {}) => {
    const daysRaw = Number(input?.days ?? 7);
    const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(90, Math.round(daysRaw))) : 7;
    const agentRaw = String(input?.agent ?? "all").toLowerCase().trim();
    const agent = ALLOWED_AGENTS.has(agentRaw) ? agentRaw : "all";
    const scope = input?.scope === "current" ? "current" : "all";
    const modeOverride =
      input?.mode === "subscriber" || input?.mode === "api" ? input.mode : null;

    const ctx = await readOrcaContext(orca);
    const focusedWs = ctx.workspaces.find((w) => w.isFocused) ?? null;

    const args = ["report", "--json", "--agent", agent, "--days", String(days)];
    if (modeOverride) {
      args.push("--mode", modeOverride);
    }
    if (scope === "current" && focusedWs?.rawPath) {
      args.push("--cwd", focusedWs.rawPath);
    }

    try {
      const { parsed } = await runLeakmeterJson(args, { signal });
      const enriched = enrichReportWithOrca(parsed, ctx);
      return {
        ok: true,
        report: enriched,
        focusedWorkspace: ctx.focused
          ? {
              displayName: ctx.focused.displayName,
              branch: ctx.focused.branch,
              path: focusedWs?.pathAnon ?? null,
            }
          : null,
        knownWorktreeCount: ctx.workspaces.length,
        activeAgents: ctx.agents,
      };
    } catch (err) {
      const code = err?.errorCode ?? "cli_failed";
      orca.log(`leakmeter.report failed (${code})`);
      return {
        ok: false,
        errorCode: code,
        message: err?.message ?? "Failed to run leakmeter report --json",
        installCommand: "npm i -g leakmeter",
        watchCommand: "leakmeter watch --agent all",
        focusedWorkspace: ctx.focused
          ? {
              displayName: ctx.focused.displayName,
              branch: ctx.focused.branch,
              path: focusedWs?.pathAnon ?? null,
            }
          : null,
      };
    }
  });

  orca.commands.register("refresh", () => {
    orca.panels.post("leakmeter.refreshRequested", { ts: Date.now() });
    return "Leakmeter refresh requested";
  });
}
