import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { formatLinesKept, formatMovedNote } from "./applyDiet.mjs";
import { buildFixReport } from "./fix.mjs";
import {
  applyRemediationPlan,
  DOCTOR_SKILL_CONTENT,
  evidenceLines,
  formatRemediationPlan,
  installDoctorSkill,
  previewRemediationAction,
} from "./remediate.mjs";
import { scanProject } from "./scanner.mjs";
import {
  classifyExistingStatusline,
  installStatusline,
} from "./statusline.mjs";

// Korean 2-set layout maps the same physical keys to jamo.
const HANGUL_PROMPT_KEYS = {
  ㅛ: "y",
  ㅜ: "n",
  ㅇ: "d",
  ㅁ: "a",
  ㅂ: "q",
  ㅃ: "q",
};

export function normalizePromptAnswer(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (HANGUL_PROMPT_KEYS[trimmed]) return HANGUL_PROMPT_KEYS[trimmed];
  if (["y", "yes", "n", "no", "d", "diff", "a", "all", "q", "quit"].includes(lower)) {
    return lower;
  }
  return lower;
}

function makeColors(enabled) {
  return {
    bold: (s) => (enabled ? `\x1b[1m${s}\x1b[0m` : s),
    cyan: (s) => (enabled ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (enabled ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (enabled ? `\x1b[33m${s}\x1b[0m` : s),
    red: (s) => (enabled ? `\x1b[31m${s}\x1b[0m` : s),
    dim: (s) => (enabled ? `\x1b[2m${s}\x1b[0m` : s),
  };
}

function createLinePrompter(stdin, stdout) {
  const rl = readline.createInterface({
    input: stdin,
    crlfDelay: Infinity,
    terminal: false,
  });
  const queue = [];
  const waiters = [];
  let closed = false;

  rl.on("line", (line) => {
    if (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve(line);
    } else {
      queue.push(line);
    }
  });

  rl.on("close", () => {
    closed = true;
    while (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve(null);
    }
  });

  return {
    async ask(promptText) {
      if (promptText) {
        stdout.write(promptText);
      }
      if (queue.length > 0) {
        return queue.shift();
      }
      if (closed) {
        return null;
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    close() {
      if (!closed) {
        closed = true;
        rl.close();
      }
    },
  };
}

function printDiffPreview(stdout, preview, c, lang) {
  stdout.write(
    `\n  ${c.dim(lang === "ko" ? `--- 미리보기: ${preview.summary} ---` : `--- Preview: ${preview.summary} ---`)}\n`,
  );
  for (const line of preview.diffLines ?? []) {
    if (line.startsWith("---") || line.startsWith("+++")) {
      stdout.write(`  ${c.cyan(line)}\n`);
    } else if (line.startsWith("-")) {
      stdout.write(`  ${c.red(line)}\n`);
    } else if (line.startsWith("+")) {
      stdout.write(`  ${c.green(line)}\n`);
    } else if (line.startsWith("!")) {
      stdout.write(`  ${c.yellow(line)}\n`);
    } else {
      stdout.write(`  ${c.dim(line)}\n`);
    }
  }
  stdout.write("\n");
}

function inspectStatuslineState(homeDir) {
  const settingsPath = path.join(homeDir, ".claude", "settings.json");
  if (!fs.existsSync(settingsPath)) {
    return { status: "not_installed", settingsPath };
  }
  try {
    const raw = fs.readFileSync(settingsPath, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: "invalid_json", settingsPath };
    }
    if (parsed.statusLine === undefined || parsed.statusLine === null) {
      return { status: "not_installed", settingsPath };
    }
    const ownership = classifyExistingStatusline(parsed.statusLine);
    if (ownership.isOwn && !ownership.isLegacy) {
      return {
        status: "already_installed",
        settingsPath,
        command: parsed.statusLine.command ?? null,
      };
    }
    return {
      status: "existing_other",
      isLegacy: ownership.isLegacy,
      settingsPath,
    };
  } catch {
    return { status: "invalid_json", settingsPath };
  }
}

function inspectDoctorSkillState({ absRoot, homeDir, project }) {
  const filePath = project
    ? path.join(absRoot, ".claude", "skills", "leakmeter-doctor", "SKILL.md")
    : path.join(homeDir, ".claude", "skills", "leakmeter-doctor", "SKILL.md");
  const displayPath = project
    ? ".claude/skills/leakmeter-doctor/SKILL.md"
    : "~/.claude/skills/leakmeter-doctor/SKILL.md";
  if (!fs.existsSync(filePath)) {
    return {
      status: "not_installed",
      scope: project ? "project" : "global",
      file: displayPath,
    };
  }
  try {
    const current = fs.readFileSync(filePath, "utf8");
    if (current === DOCTOR_SKILL_CONTENT) {
      return {
        status: "already_up_to_date",
        scope: project ? "project" : "global",
        file: displayPath,
      };
    }
    return {
      status: "outdated",
      scope: project ? "project" : "global",
      file: displayPath,
    };
  } catch {
    return {
      status: "not_installed",
      scope: project ? "project" : "global",
      file: displayPath,
    };
  }
}

function resolveAbsRoot(targetDir) {
  const resolved = path.resolve(targetDir ?? ".");
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function summarizeScanTokens(scan) {
  if (!scan) return null;
  return {
    startupTokens: scan.startupTokens,
    grade: scan.grade,
    healthScore: scan.healthScore,
    contextWindowPct: scan.contextWindowPct,
  };
}

function printBeforeAfterSummary(stdout, { beforeScan, afterScan, applied, c, lang }) {
  const L = (ko, en) => (lang === "ko" ? ko : en);
  stdout.write(`\n${c.dim("─".repeat(72))}\n`);
  if (beforeScan && afterScan) {
    const delta = afterScan.startupTokens - beforeScan.startupTokens;
    const deltaText =
      delta < 0
        ? c.green(`${delta.toLocaleString()}t`)
        : delta > 0
          ? c.yellow(`+${delta.toLocaleString()}t`)
          : c.dim("0t");
    stdout.write(
      `${c.bold(L("적용 완료", "Done"))} — ` +
        `${L("시작 컨텍스트", "Startup context")}: ` +
        `${beforeScan.startupTokens.toLocaleString()}t (${beforeScan.grade}) -> ` +
        `${c.bold(`${afterScan.startupTokens.toLocaleString()}t`)} (${c.bold(afterScan.grade)}) ` +
        `[${deltaText}]\n`,
    );
  } else {
    stdout.write(`${c.bold(L("적용 완료", "Done"))}\n`);
  }

  if (applied?.actionsApplied?.length > 0) {
    stdout.write(
      `  ${L("적용 항목", "Applied")}: ${applied.actionsApplied.join(", ")}\n`,
    );
  }
  if (applied?.promotedSkills?.length > 0) {
    stdout.write(
      `  ${L("승격 스킬", "Promoted skills")}: ${applied.promotedSkills.join(", ")}\n`,
    );
  }
  if (applied?.prunedSkills?.length > 0) {
    stdout.write(
      `  ${L("비활성 스킬", "Disabled skills")}: ${applied.prunedSkills.join(", ")}\n`,
    );
  }
  const kept = formatLinesKept(applied, lang);
  if (kept) stdout.write(`  ${c.green(kept)}\n`);
  const movedNote = formatMovedNote(applied, lang);
  if (movedNote) stdout.write(`  ${c.yellow(movedNote)}\n`);
  if (applied?.backupDir) {
    stdout.write(
      `  ${L("백업 스냅샷", "Backup")}: ${applied.backupDir} (${L("원복", "Undo")}: \`leakmeter fix --undo\`)\n`,
    );
  }
  if (applied?.globalResult) {
    stdout.write(
      `  ${L("전역 백업", "Global backup")}: ${applied.globalResult.backupRecord} (${L("원복", "Undo")}: \`leakmeter fix --undo --global\`)\n`,
    );
  }
}

export async function runInteractiveFix(options = {}) {
  const absRoot = resolveAbsRoot(options.targetDir);
  const homeDir = options.homeDir ?? os.homedir();
  const lang = options.lang === "ko" ? "ko" : "en";
  const L = (ko, en) => (lang === "ko" ? ko : en);
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const silent = Boolean(options.silent);
  const color = options.color ?? Boolean(stdout.isTTY && !process.env.NO_COLOR);
  const c = makeColors(color);
  const cancelledText = options.showStepHeaders
    ? L("취소됨 — 컨텍스트 다이어트는 적용되지 않음.", "Cancelled — no diet changes were applied.")
    : L("취소됨 — 파일 수정 없음.", "Cancelled — 0 files modified.");
  const canPrompt = options.isInteractive ?? Boolean(stdin.isTTY && stdout.isTTY);
  const projectOnly = Boolean(options.projectOnly);
  const includeLowImpact = Boolean(options.includeLowImpact);

  const beforeScan =
    options.scan ??
    scanProject(absRoot, {
      projectOnly,
      homeDir,
    });

  let plan = options.plan ?? null;
  if (!plan) {
    const fixReport = buildFixReport({
      targetDir: absRoot,
      days: options.days,
      lang,
      projectOnly,
      agent: options.agent,
      includeLowImpact,
      cacheDir: options.cacheDir,
      claudeProjectsDir: options.claudeProjectsDir,
      codexSessionsDir: options.codexSessionsDir,
      opencodeDir: options.opencodeDir,
      homeDir,
      scan: beforeScan,
      ghLogin: options.ghLogin,
    });
    plan = fixReport.remediationPlan;
  }

  const writeOut = (text) => {
    if (!silent) stdout.write(text);
  };

  if (!canPrompt && !options.yes) {
    writeOut(formatRemediationPlan(plan, { lang, color }));
    writeOut(
      `\n${c.dim(L("비대화형 환경입니다 — 수정된 파일이 없습니다. 대화형 터미널에서 실행하거나 `--apply`를 사용하세요.", "Non-interactive terminal — 0 files modified. Run in an interactive terminal or pass `--apply`."))}\n`,
    );
    return {
      status: "non_interactive",
      applied: null,
      plan,
      beforeScan,
      afterScan: null,
      selectedProjectIds: [],
      selectedGlobalIds: [],
    };
  }

  const projectActions = plan?.projectActions ?? [];
  const globalActions =
    !projectOnly && options.includeGlobal !== false
      ? (plan?.globalActions ?? [])
      : [];

  const manualProjectActions = projectActions.filter((a) => a.risk === "manual");
  const actionableProjectActions = projectActions.filter(
    (a) => a.risk !== "manual",
  );

  if (actionableProjectActions.length === 0 && globalActions.length === 0) {
    if (manualProjectActions.length > 0) {
      writeOut(
        `${c.bold(c.cyan(L("수동 확인 필요 항목", "Manual review required")))}\n`,
      );
      for (const a of manualProjectActions) {
        writeOut(
          `  ${c.yellow("[MANUAL]")} ${c.bold(L(a.titleKo, a.titleEn))}\n`,
        );
        writeOut(`           ${c.dim(L(a.detailKo, a.detailEn))}\n`);
      }
    } else {
      writeOut(
        `${c.green(L("자동 보완 대기 항목이 없습니다.", "No automated remediation actions queued."))}\n`,
      );
    }
    return {
      status: "noop",
      applied: null,
      plan,
      beforeScan,
      afterScan: null,
      selectedProjectIds: [],
      selectedGlobalIds: [],
    };
  }

  const selectedProjectIds = [];
  const selectedGlobalIds = [];

  if (options.yes) {
    for (const a of actionableProjectActions) {
      if (a.risk === "safe") {
        selectedProjectIds.push(a.id);
      } else if (a.kind === "prune_unused_skills" && options.pruneUnusedSkills) {
        selectedProjectIds.push(a.id);
      }
    }
    if (options.global) {
      for (const a of globalActions) {
        if (a.kind === "global_github_headers_helper" && !a.hasGhCli) continue;
        if (a.kind === "global_auto_compact_window") continue; // needs its own yes
        if (a.kind === "prune_unused_skills" && !options.pruneUnusedSkills) {
          continue;
        }
        selectedGlobalIds.push(a.id);
      }
    }
  } else {
    const ownsPrompter = !options.prompter;
    const prompter = options.prompter ?? createLinePrompter(stdin, stdout);
    const repoName = path.basename(absRoot) || absRoot;
    const estSave = plan?.estimatedSavedTokens ?? 0;

    try {
      const stepHeader = options.showStepHeaders ? "[2/3] " : "";
      writeOut(
        `\n${c.bold(c.cyan(`${stepHeader}${L(`프로젝트 컨텍스트 다이어트 계획 — ${repoName}`, `Project Context Diet Plan — ${repoName}`)}`))}` +
          `${estSave > 0 ? ` ${c.green(`(est. -${estSave.toLocaleString()}t ${L("시작 토큰", "startup")})`)}` : ""}\n`,
      );
      writeOut(
        `  ${c.dim(L("승인하기 전에는 아무것도 바뀌지 않음 · d: 바뀔 내용 먼저 보기 · 되돌리기: leakmeter fix --undo", "Nothing changes until you approve it · d: see the exact change first · undo: leakmeter fix --undo"))}\n`,
      );

      for (const a of manualProjectActions) {
        writeOut(
          `  ${c.yellow("[MANUAL]")} ${c.bold(L(a.titleKo, a.titleEn))}\n`,
        );
        writeOut(`           ${c.dim(L(a.detailKo, a.detailEn))}\n`);
      }

      let approveAllSafe = false;
      for (let idx = 0; idx < actionableProjectActions.length; idx++) {
        const action = actionableProjectActions[idx];
        const badge =
          action.risk === "safe"
            ? c.green("[PROJECT]")
            : c.yellow("[OPT-IN]");
        const saveTag =
          action.estimatedSavedTokens > 0
            ? c.green(` (-${action.estimatedSavedTokens.toLocaleString()}t)`)
            : "";

        writeOut(
          `\n  ${idx + 1}. ${badge} ${c.bold(L(action.titleKo, action.titleEn))}${saveTag}\n`,
        );
        writeOut(`     ${c.dim(L(action.detailKo, action.detailEn))}\n`);
        for (const line of evidenceLines(action, lang)) writeOut(`     • ${line}\n`);

        if (approveAllSafe && action.risk === "safe") {
          selectedProjectIds.push(action.id);
          writeOut(`     ${c.green(L("(안전 항목 일괄 승인됨)", "(approved via all safe)"))}\n`);
          continue;
        }

        const isSafe = action.risk === "safe";
        while (true) {
          const prompt = isSafe
            ? L(
                "     적용할까요? [y]예 / [n]아니오 / [d]diff / [a]안전전체 / [q]취소 (기본: n) > ",
                "     Apply? [y]es / [n]o / [d]iff / [a]ll safe / [q]uit (default: n) > ",
              )
            : L(
                "     옵트인 항목을 적용할까요? [y]예 / [N]아니오 / [d]diff / [q]취소 > ",
                "     Apply opt-in? [y]es / [N]o / [d]iff / [q]uit > ",
              );
          const ans = normalizePromptAnswer(await prompter.ask(prompt));
          if (ans === null || ans === "q" || ans === "quit") {
            writeOut(
              `\n${c.yellow(cancelledText)}\n`,
            );
            return {
              status: "cancelled",
              applied: null,
              plan,
              beforeScan,
              afterScan: null,
              selectedProjectIds: [],
              selectedGlobalIds: [],
            };
          }
          if (ans === "d" || ans === "diff") {
            const preview = previewRemediationAction(absRoot, action, {
              homeDir,
              includeLowImpact,
              scan: beforeScan,
            });
            printDiffPreview(stdout, preview, c, lang);
            continue;
          }
          if (ans === "y" || ans === "yes") {
            selectedProjectIds.push(action.id);
            break;
          }
          if (isSafe && (ans === "a" || ans === "all")) {
            approveAllSafe = true;
            selectedProjectIds.push(action.id);
            break;
          }
          if (ans === "n" || ans === "no" || ans === "") {
            writeOut(`     ${c.dim(L("(건너뜀)", "(skipped)"))}\n`);
            break;
          }
          writeOut(
            `     ${c.dim(
              isSafe
                ? L("y, n, d, a, q 중에서 입력하세요.", "Enter y, n, d, a, or q.")
                : L("y, n, d, q 중에서 입력하세요.", "Enter y, n, d, or q."),
            )}\n`,
          );
        }
      }

      if (globalActions.length > 0) {
        const gHeader = options.showStepHeaders ? "[3/3] " : "";
        writeOut(
          `\n${c.bold(
            c.yellow(
              `${gHeader}${L("선택적 전역 항목 (~/.claude 변경 — 기본 꺼짐)", "Optional Global Actions (touches ~/.claude — OFF by default)")}`,
            ),
          )}\n`,
        );

        for (let gIdx = 0; gIdx < globalActions.length; gIdx++) {
          const action = globalActions[gIdx];
          const num = actionableProjectActions.length + gIdx + 1;
          const saveTag =
            action.estimatedSavedTokens > 0
              ? c.green(` (-${action.estimatedSavedTokens.toLocaleString()}t)`)
              : "";
          if (action.kind === "global_github_headers_helper" && !action.hasGhCli) {
            writeOut(
              `\n  ${num}. ${c.yellow("[GLOBAL · MANUAL]")} ${c.bold(L(action.titleKo, action.titleEn))}\n`,
            );
            writeOut(`     ${c.dim(L(action.detailKo, action.detailEn))}\n`);
            continue;
          }

          writeOut(
            `\n  ${num}. ${c.yellow("[GLOBAL]")} ${c.bold(L(action.titleKo, action.titleEn))}${saveTag}\n`,
          );
          writeOut(`     ${c.dim(L(action.detailKo, action.detailEn))}\n`);
          for (const line of evidenceLines(action, lang)) writeOut(`     • ${line}\n`);

          while (true) {
            const prompt = L(
              "     전역 항목을 검토·적용할까요? [y]예 / [N]아니오 / [d]diff / [q]취소 > ",
              "     Review & apply global action? [y]es / [N]o / [d]iff / [q]uit > ",
            );
            const ans = normalizePromptAnswer(await prompter.ask(prompt));
            if (ans === null || ans === "q" || ans === "quit") {
              writeOut(
                `\n${c.yellow(cancelledText)}\n`,
              );
              return {
                status: "cancelled",
                applied: null,
                plan,
                beforeScan,
                afterScan: null,
                selectedProjectIds: [],
                selectedGlobalIds: [],
              };
            }
            if (ans === "d" || ans === "diff") {
              const preview = previewRemediationAction(absRoot, action, {
                homeDir,
                includeLowImpact,
                scan: beforeScan,
              });
              printDiffPreview(stdout, preview, c, lang);
              continue;
            }
            if (ans === "y" || ans === "yes") {
              selectedGlobalIds.push(action.id);
              break;
            }
            if (ans === "n" || ans === "no" || ans === "") {
              writeOut(`     ${c.dim(L("(건너뜀)", "(skipped)"))}\n`);
              break;
            }
            writeOut(
              `     ${c.dim(L("y, n, d, q 중에서 입력하세요.", "Enter y, n, d, or q."))}\n`,
            );
          }
        }
      }
    } finally {
      if (ownsPrompter) prompter.close();
    }
  }

  if (selectedProjectIds.length === 0 && selectedGlobalIds.length === 0) {
    writeOut(
      `\n${c.dim(L("선택된 항목이 없습니다 (파일 수정 없음).", "No actions selected (0 files modified)."))}\n`,
    );
    return {
      status: "noop",
      applied: null,
      plan,
      beforeScan,
      afterScan: null,
      selectedProjectIds: [],
      selectedGlobalIds: [],
    };
  }

  const applied = applyRemediationPlan(absRoot, {
    homeDir,
    projectOnly,
    includeLowImpact,
    global: selectedGlobalIds.length > 0,
    pruneUnusedSkills:
      selectedProjectIds.includes("prune_unused_skills:project") ||
      selectedGlobalIds.includes("prune_unused_skills:global"),
    ghLogin: options.ghLogin,
    scan: beforeScan,
    plan,
    selectedActionIds: [...selectedProjectIds, ...selectedGlobalIds],
  });

  const afterScan = scanProject(absRoot, {
    projectOnly,
    homeDir,
  });

  if (!silent) {
    printBeforeAfterSummary(stdout, {
      beforeScan,
      afterScan,
      applied,
      c,
      lang,
    });
  }

  return {
    status: applied.status,
    applied,
    plan,
    beforeScan,
    afterScan,
    selectedProjectIds,
    selectedGlobalIds,
  };
}

export async function runInitWizard(options = {}) {
  const absRoot = resolveAbsRoot(options.targetDir);
  const homeDir = options.homeDir ?? os.homedir();
  const lang = options.lang === "ko" ? "ko" : "en";
  const L = (ko, en) => (lang === "ko" ? ko : en);
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const silent = Boolean(options.json || options.silent);
  const color = options.color ?? Boolean(stdout.isTTY && !process.env.NO_COLOR);
  const c = makeColors(color);
  const canPrompt = options.isInteractive ?? Boolean(stdin.isTTY && stdout.isTTY);
  const projectOnly = Boolean(options.projectOnly);
  const projectSkill = Boolean(options.projectSkill || projectOnly);

  const writeOut = (text) => {
    if (!silent) stdout.write(text);
  };

  const currentStatusline = inspectStatuslineState(homeDir);
  const currentSkill = inspectDoctorSkillState({
    absRoot,
    homeDir,
    project: projectSkill,
  });

  if (!canPrompt && !options.yes) {
    const beforeScan = scanProject(absRoot, { projectOnly, homeDir });
    const fixReport = buildFixReport({
      targetDir: absRoot,
      days: options.days,
      lang,
      projectOnly,
      agent: options.agent,
      includeLowImpact: Boolean(options.includeLowImpact),
      cacheDir: options.cacheDir,
      claudeProjectsDir: options.claudeProjectsDir,
      codexSessionsDir: options.codexSessionsDir,
      opencodeDir: options.opencodeDir,
      homeDir,
      scan: beforeScan,
      ghLogin: options.ghLogin,
    });
    const plan = fixReport.remediationPlan;

    writeOut(
      `\n${c.bold(c.cyan(L("Leakmeter 설정 및 컨텍스트 다이어트 (로컬 전용 · 0 bytes 업로드)", "Leakmeter Setup & Context Diet (0 bytes uploaded · all edits reversible)")))}\n`,
    );
    writeOut(`${c.dim("─".repeat(72))}\n`);
    writeOut(
      `  statusLine: ${currentStatusline.status}\n` +
        `  /leakmeter-doctor (${currentSkill.scope}): ${currentSkill.status}\n\n`,
    );
    writeOut(formatRemediationPlan(plan, { lang, color }));
    writeOut(
      `\n${c.dim(
        L(
          "비대화형 터미널입니다 — 수정된 파일이 없습니다.\n대화형 터미널에서 실행하거나 `--yes`로 statusLine + /leakmeter-doctor 연결, `--yes --apply`로 안전 프로젝트 수정까지 적용하세요.",
          "Non-interactive terminal — 0 files modified.\nRun in an interactive terminal, or pass `--yes` to connect statusLine + /leakmeter-doctor, or `--yes --apply` to also apply safe [PROJECT] fixes.",
        ),
      )}\n`,
    );
    return {
      status: "non_interactive",
      integrations: {
        statusline: currentStatusline,
        doctorSkill: currentSkill,
      },
      beforeScan,
      afterScan: null,
      plan,
      applied: null,
      selectedProjectIds: [],
      selectedGlobalIds: [],
    };
  }

  writeOut(
    `\n${c.bold(c.cyan(L("Leakmeter 설정 및 컨텍스트 다이어트 (로컬 전용 · --undo 원복 지원)", "Leakmeter Setup & Context Diet (0 bytes uploaded · reversible via --undo)")))}\n`,
  );
  writeOut(`${c.dim("─".repeat(72))}\n`);
  writeOut(
    `${c.bold(c.cyan(`[1/3] ${L("연동 항목 연결", "Connect integrations")}`))}\n`,
  );

  const prompter =
    !options.yes ? (options.prompter ?? createLinePrompter(stdin, stdout)) : null;
  const ownsPrompter = Boolean(prompter && !options.prompter);

  const integrations = {
    statusline: { status: "skipped" },
    doctorSkill: { status: "skipped" },
  };

  try {
    const askYesDefaultYes = async (promptText) => {
      while (true) {
        const ans = normalizePromptAnswer(await prompter.ask(promptText));
        if (ans === null || ans === "q" || ans === "quit") return "cancel";
        if (ans === "" || ans === "y" || ans === "yes") return "yes";
        if (ans === "n" || ans === "no") return "no";
        writeOut(
          `  ${c.dim(L("y, n, q 중에서 입력하세요.", "Enter y, n, or q."))}\n`,
        );
      }
    };

    // 1a. Claude Code statusLine
    if (options.noStatusline || projectOnly) {
      integrations.statusline = { status: "skipped" };
    } else if (currentStatusline.status === "already_installed") {
      integrations.statusline = currentStatusline;
      writeOut(
        `  ${c.green("[ok]")} Claude Code statusLine (${L("이미 설정됨", "already configured")})\n`,
      );
    } else {
      const choice = options.yes
        ? "yes"
        : await askYesDefaultYes(
            L(
              "  Claude Code statusLine을 ~/.claude/settings.json에 연결할까요? [Y/n] > ",
              "  Connect Claude Code statusLine in ~/.claude/settings.json? [Y/n] > ",
            ),
          );
      if (choice === "cancel") {
        writeOut(
          `\n${c.yellow(L("취소됨 — 파일 수정 없음.", "Cancelled — 0 files modified."))}\n`,
        );
        return {
          status: "cancelled",
          integrations,
          beforeScan: null,
          afterScan: null,
          plan: null,
          applied: null,
          selectedProjectIds: [],
          selectedGlobalIds: [],
        };
      }
      if (choice === "yes") {
        const res = installStatusline({
          homeDir,
          command: options.statuslineCommand,
          binPath: options.binPath,
        });
        integrations.statusline = res;
        if (res.status === "installed") {
          writeOut(
            `  ${c.green("[ok]")} ${L("statusLine 연결 완료", "Connected statusLine")}: ${res.settingsPath}\n`,
          );
          if (res.ephemeralPath) {
            writeOut(
              `  ${c.yellow("[warn]")} ${L("임시 npx 경로입니다. `npm i -g leakmeter && leakmeter statusline --install`을 권장합니다.", "Temporary npx path detected. Run `npm i -g leakmeter && leakmeter statusline --install` for a permanent path.")}\n`,
            );
          }
        } else if (res.status === "existing_preserved") {
          writeOut(
            `  ${c.yellow("[keep]")} ${L("기존 statusLine 보존 (덮어쓰지 않음)", "Existing statusLine preserved (not overwritten)")}: ${res.settingsPath}\n`,
          );
        } else if (res.status === "already_installed") {
          writeOut(
            `  ${c.green("[ok]")} Claude Code statusLine (${L("이미 설정됨", "already configured")})\n`,
          );
        } else {
          writeOut(
            `  ${c.red("[err]")} ${L("settings.json 파싱 실패 (수정하지 않음)", "Could not parse settings.json (left unchanged)")}: ${res.settingsPath}\n`,
          );
        }
      } else {
        integrations.statusline = { status: "skipped" };
        writeOut(`  ${c.dim(L("(statusLine 건너뜀)", "(skipped statusLine)"))}\n`);
      }
    }

    // 1b. /leakmeter-doctor skill
    if (options.noSkill) {
      integrations.doctorSkill = { status: "skipped" };
    } else if (currentSkill.status === "already_up_to_date") {
      integrations.doctorSkill = currentSkill;
      writeOut(
        `  ${c.green("[ok]")} /leakmeter-doctor (${currentSkill.scope}, ${L("최신 상태", "already up to date")})\n`,
      );
    } else {
      const targetLabel = projectSkill
        ? ".claude/skills/leakmeter-doctor/SKILL.md"
        : "~/.claude/skills/leakmeter-doctor/SKILL.md";
      const choice = options.yes
        ? "yes"
        : await askYesDefaultYes(
            L(
              `  /leakmeter-doctor 스킬을 ${targetLabel}에 설치할까요? [Y/n] > `,
              `  Install /leakmeter-doctor skill to ${targetLabel}? [Y/n] > `,
            ),
          );
      if (choice === "cancel") {
        writeOut(
          `\n${c.yellow(L("취소됨 — 이후 단계 건너뜀.", "Cancelled — remaining steps skipped."))}\n`,
        );
        return {
          status: "cancelled",
          integrations,
          beforeScan: null,
          afterScan: null,
          plan: null,
          applied: null,
          selectedProjectIds: [],
          selectedGlobalIds: [],
        };
      }
      if (choice === "yes") {
        const res = installDoctorSkill({
          targetDir: absRoot,
          homeDir,
          project: projectSkill,
        });
        integrations.doctorSkill = res;
        writeOut(
          `  ${c.green("[ok]")} /leakmeter-doctor ${res.status} (${res.scope}): ${res.file}\n`,
        );
      } else {
        integrations.doctorSkill = { status: "skipped" };
        writeOut(
          `  ${c.dim(L("(/leakmeter-doctor 건너뜀)", "(skipped /leakmeter-doctor)"))}\n`,
        );
      }
    }

    // Step [2/3] & [3/3]: Diagnose and run interactive diet (or preview only on --yes without --apply)
    const beforeScan = scanProject(absRoot, { projectOnly, homeDir });
    const fixReport = buildFixReport({
      targetDir: absRoot,
      days: options.days,
      lang,
      projectOnly,
      agent: options.agent,
      includeLowImpact: Boolean(options.includeLowImpact),
      cacheDir: options.cacheDir,
      claudeProjectsDir: options.claudeProjectsDir,
      codexSessionsDir: options.codexSessionsDir,
      opencodeDir: options.opencodeDir,
      homeDir,
      scan: beforeScan,
      ghLogin: options.ghLogin,
    });

    let dietResult;
    if (options.yes && !options.apply) {
      writeOut(`\n${c.bold(c.cyan(`[2/3] ${L("프로젝트 보완 계획 (읽기 전용)", "Project Context Diet Plan (read-only)")}`))}\n`);
      writeOut(formatRemediationPlan(fixReport.remediationPlan, { lang, color }));
      writeOut(
        `${c.dim(
          L(
            "참고: `leakmeter fix -i`로 항목별 diff 확인·승인, `leakmeter fix --apply`로 안전 프로젝트 수정 적용.",
            "Tip: Run `leakmeter fix -i` to review & approve item-by-item, or `leakmeter fix --apply` for safe project fixes.",
          ),
        )}\n`,
      );
      dietResult = {
        status: "preview_only",
        applied: null,
        plan: fixReport.remediationPlan,
        beforeScan,
        afterScan: null,
        selectedProjectIds: [],
        selectedGlobalIds: [],
      };
    } else {
      dietResult = await runInteractiveFix({
        ...options,
        targetDir: absRoot,
        homeDir,
        lang,
        stdin,
        stdout,
        color,
        silent,
        scan: beforeScan,
        plan: fixReport.remediationPlan,
        prompter,
        yes: Boolean(options.yes && options.apply),
        isInteractive: !options.yes,
        showStepHeaders: true,
      });
    }

    if (
      integrations.statusline.status === "installed" ||
      (integrations.doctorSkill.scope === "global" &&
        ["installed", "updated"].includes(integrations.doctorSkill.status))
    ) {
      writeOut(
        `\n${L("statusLine·스킬 원복 (한 번에 한 항목)", "Undo the statusLine / skill install (one item per run)")}: \`leakmeter fix --undo --global\`\n`,
      );
    }
    writeOut(
      `\n${c.dim(
        L(
          "도움말: Claude Code 안에서 `/leakmeter-doctor`를 호출하면 문장 압축 diff를 제안합니다. `leakmeter watch`로 실시간 캐시 추세를 보세요.",
          "Tip: Run `/leakmeter-doctor` inside Claude Code for human-guided prose compression, and `leakmeter watch` for live cache trends.",
        ),
      )}\n`,
    );

    return {
      status: dietResult.status === "cancelled" ? "cancelled" : dietResult.status === "applied" ? "applied" : "connected",
      integrations,
      beforeScan,
      afterScan: dietResult.afterScan,
      plan: dietResult.plan,
      applied: dietResult.applied,
      selectedProjectIds: dietResult.selectedProjectIds,
      selectedGlobalIds: dietResult.selectedGlobalIds,
    };
  } finally {
    if (ownsPrompter) prompter.close();
  }
}

export function sanitizeScanSummary(scan) {
  return summarizeScanTokens(scan);
}
