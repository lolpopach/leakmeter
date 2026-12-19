// Leakmeter Orca Panel — zero-dependency ESM frame UI.
// Connects to Orca's worker via window.orca.plugin.request('leakmeter.report', ...).
// Also supports manual JSON import/paste fallback when CLI is absent.

const AGENT_ORDER = ["claude", "codex", "opencode"];
const AGENT_SHORT = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };
const AGENT_FULL = { claude: "Claude Code", codex: "Codex CLI", opencode: "OpenCode" };
const DEFAULT_MIN_SUB_N = 5;

const state = {
  days: 7,
  scope: "all",
  loading: false,
  report: null,
  focusedWorkspace: null,
  error: null,
  expandedKey: null,
  showJsonImport: false,
  jsonDraft: "",
  jsonError: null,
  toast: null,
  isManualSnapshot: false,
};

let toastTimer = null;
const rootEl = document.getElementById("app");

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, "");
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function createGaugeSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "lm-mark");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("aria-hidden", "true");

  const arc = document.createElementNS(ns, "path");
  arc.setAttribute("d", "M4.5 16.5a8.5 8.5 0 1 1 15 0");
  arc.setAttribute("stroke-linecap", "square");
  svg.appendChild(arc);

  const needle = document.createElementNS(ns, "path");
  needle.setAttribute("d", "M12 13.5l4.2-4.8");
  needle.setAttribute("stroke", "var(--lm-leak)");
  needle.setAttribute("stroke-width", "2");
  needle.setAttribute("stroke-linecap", "square");
  svg.appendChild(needle);

  const pivot = document.createElementNS(ns, "circle");
  pivot.setAttribute("cx", "12");
  pivot.setAttribute("cy", "14");
  pivot.setAttribute("r", "1.6");
  pivot.setAttribute("fill", "currentColor");
  pivot.setAttribute("stroke", "none");
  svg.appendChild(pivot);

  const base = document.createElementNS(ns, "path");
  base.setAttribute("d", "M3 19.5h18");
  svg.appendChild(base);

  return svg;
}

function showToast(msg) {
  state.toast = msg;
  if (toastTimer) clearTimeout(toastTimer);
  render();
  toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 2200);
}

function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(`복사됨: ${text}`),
        () => fallbackCopy(text),
      );
      return;
    }
  } catch {
    // ignore clipboard denial in isolated webview
  }
  fallbackCopy(text);
}

function fallbackCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(`복사됨: ${text}`);
  } catch {
    showToast("복사 실패 — 직접 선택해 복사하세요");
  }
}

function fmtTokens(n) {
  const num = Number(n ?? 0) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}Mt`;
  if (num >= 10_000) return `${Math.round(num / 1_000).toLocaleString()}Kt`;
  return `${num.toLocaleString()}t`;
}

function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "미확인";
  return `$${Number(v).toFixed(2)}`;
}

function fmtSubHit(metrics, minN = DEFAULT_MIN_SUB_N) {
  const n = Number(metrics?.subagentWarmTurns ?? 0);
  const pct = metrics?.subagentCacheHitRatePct;
  if (n < minN || pct === null || pct === undefined) {
    return { text: `--(n=${n})`, isSmall: true, isAlert: false, n, pct: null };
  }
  const main = metrics?.mainCacheHitRatePct;
  const isAlert = pct < 50 || (main !== null && main !== undefined && main - pct >= 25);
  return { text: `${pct}%`, isSmall: false, isAlert, n, pct };
}

function fmtMissCausesCompact(a) {
  const mc = a?.missCauses;
  if (!mc) return "";
  const parts = [];
  if (mc.ttlExpiry > 0) {
    if (a.ttlMode === "best-effort") {
      parts.push(`축출가능 ${mc.ttlExpiry}`);
    } else if (a.ttlMode === "mixed" && mc.evictionPossible > 0) {
      const guaranteed = mc.ttlExpiry - mc.evictionPossible;
      if (guaranteed > 0) parts.push(`TTL ${guaranteed}`);
      parts.push(`축출가능 ${mc.evictionPossible}`);
    } else {
      parts.push(`TTL ${mc.ttlExpiry}`);
    }
  }
  if (mc.prefixMutation > 0) parts.push(`프리픽스 ${mc.prefixMutation}`);
  if (mc.modelSwitch > 0) parts.push(`모델전환 ${mc.modelSwitch}`);
  return parts.join(" · ");
}

function fmtMissedValue(a, isSubscriber) {
  const tok = Number(a?.missedSavingsTokens ?? 0);
  if (isSubscriber) return fmtTokens(tok);
  if (a?.missedSavingsUsd !== null && a?.missedSavingsUsd !== undefined) {
    const extra =
      a.unverifiedMissedTokens > 0
        ? `+${fmtTokens(a.unverifiedMissedTokens)}`
        : "";
    return `${fmtUsd(a.missedSavingsUsd)}${extra}`;
  }
  return `${fmtTokens(tok)}(미확인)`;
}

function fmtWriteValue(a, isSubscriber) {
  if (!a) return "--";
  if (a.writeSurchargeStatus === "na") return "N/A (할증 없음)";
  if (a.writeSurchargeStatus === "unknown") return "미확인";
  if (isSubscriber) return fmtTokens(a.writeSurchargeTokens ?? 0);
  return fmtUsd(a.writeSurchargeUsd);
}

function fmtResetCountdown(resetsAt) {
  if (!resetsAt) return "";
  const targetMs = resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
  const diffSec = Math.max(0, Math.round((targetMs - Date.now()) / 1000));
  if (diffSec === 0) return "";
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d${h % 24}h`;
  return `${h}:${String(m).padStart(2, "0")}`;
}

function activeAgentColumns(report) {
  const seen = new Set();
  for (const a of report?.agents ?? []) {
    if (a?.id) seen.add(a.id);
  }
  for (const wt of report?.worktrees ?? []) {
    for (const id of Object.keys(wt.agents ?? {})) seen.add(id);
  }
  const ordered = AGENT_ORDER.filter((id) => seen.has(id));
  return ordered.length > 0 ? ordered : ["claude"];
}

function renderHeader(report) {
  const isSub = report?.mode === "subscriber";
  const modeLabel = report
    ? isSub
      ? "구독자 · $ 숨김"
      : "API · $ 표시"
    : "대기";

  const left = el("div", { class: "lm-brand" }, [
    createGaugeSvg(),
    el("span", { class: "lm-title", text: "Leakmeter" }),
    el("span", { class: "lm-basis", text: "첫 턴 제외" }),
  ]);

  const right = el("div", { class: "lm-header-actions" }, [
    el("span", {
      class: `lm-pill${report && !isSub ? " lm-pill--leak" : ""}`,
      text: state.isManualSnapshot ? `${modeLabel} · 수동` : modeLabel,
    }),
    el("button", {
      type: "button",
      class: "lm-btn",
      text: state.loading ? "측정 중…" : "갱신",
      disabled: state.loading,
      onClick: () => void fetchReport(),
    }),
  ]);

  return el("header", { class: "lm-header" }, [left, right]);
}

function renderLimitStrip(report) {
  const ls = report?.limitSummary;
  if (!ls || (!ls.latestFiveHour && !ls.latestSevenDay)) return null;

  const chips = [];
  if (ls.latestFiveHour) {
    const pct = Math.round(ls.latestFiveHour.usedPct ?? 0);
    const rst = fmtResetCountdown(ls.latestFiveHour.resetsAt);
    chips.push(
      el("span", {
        class: pct >= 80 ? "lm-warn" : "",
        text: `5h ${pct}%${rst ? ` ↺${rst}` : ""}`,
      }),
    );
  }
  if (ls.latestSevenDay) {
    const pct = Math.round(ls.latestSevenDay.usedPct ?? 0);
    const rst = fmtResetCountdown(ls.latestSevenDay.resetsAt);
    chips.push(
      el("span", {
        class: pct >= 80 ? "lm-warn" : "",
        text: `7d ${pct}%${rst ? ` ↺${rst}` : ""}`,
      }),
    );
  }
  if (ls.missEvents > 0) {
    chips.push(
      el("span", {
        class: "lm-warn",
        text: `미스 직후 +${ls.missWindowDeltaPct}%p (${ls.missEvents}회)`,
      }),
    );
  }

  return el("section", { class: "lm-limits", "aria-label": "구독 한도 요약" }, [
    el("div", { class: "lm-limits-metrics" }, chips),
    el("span", { class: "lm-limits-note", text: "관찰값 · 인과 아님" }),
  ]);
}

function renderToolbar() {
  const daySeg = el(
    "div",
    { class: "lm-seg", role: "group", "aria-label": "집계 기간" },
    [7, 14, 30].map((d) =>
      el("button", {
        type: "button",
        class: `lm-btn${state.days === d ? " lm-btn--active" : ""}`,
        text: `${d}d`,
        onClick: () => {
          if (state.days === d) return;
          state.days = d;
          void fetchReport();
        },
      }),
    ),
  );

  const scopeSeg = el(
    "div",
    { class: "lm-seg", role: "group", "aria-label": "워크트리 범위" },
    [
      { id: "all", label: "전체" },
      { id: "current", label: "현재 WT" },
    ].map((opt) =>
      el("button", {
        type: "button",
        class: `lm-btn${state.scope === opt.id ? " lm-btn--active" : ""}`,
        text: opt.label,
        disabled: opt.id === "current" && !state.focusedWorkspace && !state.isManualSnapshot,
        onClick: () => {
          if (state.scope === opt.id) return;
          state.scope = opt.id;
          if (state.isManualSnapshot) {
            render();
          } else {
            void fetchReport();
          }
        },
      }),
    ),
  );

  const rightBtns = el("div", { class: "lm-header-actions" }, [
    el("button", {
      type: "button",
      class: `lm-btn lm-btn--ghost${state.showJsonImport ? " lm-btn--active" : ""}`,
      text: "JSON 연결",
      onClick: () => {
        state.showJsonImport = !state.showJsonImport;
        state.jsonError = null;
        render();
      },
    }),
    el("button", {
      type: "button",
      class: "lm-btn lm-btn--ghost",
      text: "watch 복사",
      onClick: () => copyText("leakmeter watch --agent all"),
    }),
  ]);

  return el("div", { class: "lm-toolbar" }, [
    el("div", { class: "lm-header-actions" }, [daySeg, scopeSeg]),
    rightBtns,
  ]);
}

function renderAgentSummary(report) {
  const agents = report?.agents ?? [];
  if (agents.length === 0) return null;
  const isSub = report.mode === "subscriber";
  const minN = report.minSubSampleTurns ?? DEFAULT_MIN_SUB_N;

  const cards = agents.map((a) => {
    if (a.turnsCount === 0 && a.statusMessageKo) {
      return el("div", { class: "lm-agent-card" }, [
        el("div", { class: "lm-agent-card-top" }, [
          el("span", { class: "lm-agent-name", text: AGENT_FULL[a.id] ?? a.label }),
          el("span", { class: "lm-pill", text: "정보 없음" }),
        ]),
        el("div", { class: "lm-status-note", text: a.statusMessageKo }),
      ]);
    }

    const sub = fmtSubHit(a, minN);
    const mainText =
      a.mainCacheHitRatePct !== null && a.mainCacheHitRatePct !== undefined
        ? `${a.mainCacheHitRatePct}%`
        : "--";
    const causes = fmtMissCausesCompact(a);

    return el(
      "div",
      { class: `lm-agent-card${sub.isAlert ? " lm-agent-card--alert" : ""}` },
      [
        el("div", { class: "lm-agent-card-top" }, [
          el("span", { class: "lm-agent-name", text: AGENT_FULL[a.id] ?? a.label }),
          el("span", {
            class: `lm-pill${sub.isAlert ? " lm-pill--leak" : ""}`,
            text: sub.isAlert
              ? "서브 누수"
              : sub.isSmall
                ? "소표본"
                : `${a.sessionsCount}세션`,
          }),
        ]),
        el("div", { class: "lm-agent-hit-row" }, [
          el("span", {
            class: `lm-sub-big${sub.isAlert ? " lm-sub-big--leak" : sub.isSmall ? " lm-sub-big--muted" : ""}`,
            text: `서브 ${sub.text}`,
          }),
          el("span", {
            class: "lm-main-inline",
            text: `메인 ${mainText}(n=${a.mainWarmTurns ?? 0})`,
          }),
        ]),
        el("div", { class: "lm-agent-meta" }, [
          el("span", { text: `놓친 ${fmtMissedValue(a, isSub)}` }),
          el("span", { text: `쓰기 ${fmtWriteValue(a, isSub)}` }),
          causes ? el("span", { text: causes }) : null,
        ]),
      ],
    );
  });

  return el("section", {}, [
    el("div", { class: "lm-section-head" }, [
      el("span", { class: "lm-section-label", text: `에이전트 합계 (${report.days}d)` }),
      el("span", {
        class: "lm-basis",
        text: `n<${minN}이면 --(n=X) 표시`,
      }),
    ]),
    el("div", { class: "lm-agents-grid" }, cards),
  ]);
}

function renderWorktreeDetail(wt, cols, isSub, minN) {
  const detailCards = [];
  for (const agId of cols) {
    const a = wt.agents?.[agId];
    if (!a) continue;
    const sub = fmtSubHit(a, minN);
    const causes = fmtMissCausesCompact(a) || "감지된 중도 붕괴 없음";
    detailCards.push(
      el("div", { class: "lm-detail-card" }, [
        el("div", { class: "lm-agent-name", text: AGENT_FULL[agId] ?? agId }),
        el("div", {
          class: "lm-mono",
          text: `서브 ${sub.text} (n=${a.subagentWarmTurns ?? 0}/${a.subagentChainsCount ?? 0}ch) · 첫 턴 포함 ${a.subagentCacheHitRateInclColdPct ?? "--"}%`,
        }),
        el("div", {
          class: "lm-mono",
          text: `메인 ${a.mainCacheHitRatePct ?? "--"}% (n=${a.mainWarmTurns ?? 0}) · 1턴 체인 제외 ${a.singleTurnSubagentChains ?? 0}`,
        }),
        el("div", { class: "lm-cell-miss", text: `원인: ${causes}` }),
        el("div", {
          class: "lm-cell-miss",
          text: `놓친 ${fmtMissedValue(a, isSub)} · 쓰기 ${fmtWriteValue(a, isSub)}`,
        }),
      ]),
    );
  }

  const fixCmd = `leakmeter fix ${wt.path} --agent all`;
  const watchCmd = `leakmeter watch ${wt.path} --agent all`;

  return el("tr", { class: "lm-detail-row" }, [
    el("td", { colspan: cols.length + 1 }, [
      el("div", { class: "lm-detail-grid" }, detailCards),
      el("div", { class: "lm-detail-actions" }, [
        el("code", { class: "lm-cmd", text: fixCmd }),
        el("button", {
          type: "button",
          class: "lm-btn",
          text: "fix 복사",
          onClick: (ev) => {
            ev.stopPropagation();
            copyText(fixCmd);
          },
        }),
        el("button", {
          type: "button",
          class: "lm-btn",
          text: "watch 복사",
          onClick: (ev) => {
            ev.stopPropagation();
            copyText(watchCmd);
          },
        }),
      ]),
    ]),
  ]);
}

function renderWorktreeMatrix(report) {
  const worktrees = report?.worktrees ?? [];
  const cols = activeAgentColumns(report);
  const isSub = report.mode === "subscriber";
  const minN = report.minSubSampleTurns ?? DEFAULT_MIN_SUB_N;

  const filtered =
    state.scope === "current"
      ? worktrees.filter((w) => w.isFocused || w.isCurrent)
      : worktrees;

  if (filtered.length === 0) {
    return el("div", { class: "lm-box" }, [
      el("div", { class: "lm-box-title", text: "일치하는 워크트리 로그가 없습니다" }),
      el("div", {
        class: "lm-status-note",
        text: `최근 ${report.days}일 기준 필터 조건에 해당하는 세션이 없습니다. 기간을 늘리거나 '전체'를 선택하세요.`,
      }),
    ]);
  }

  const thead = el("thead", {}, [
    el("tr", {}, [
      el("th", { text: "워크트리 / 경로" }),
      ...cols.map((id) =>
        el("th", { class: "lm-col-agent", text: AGENT_SHORT[id] ?? id }),
      ),
    ]),
  ]);

  const rows = [];
  for (const wt of filtered) {
    const isExpanded = state.expandedKey === wt.path;
    const isCurr = Boolean(wt.isFocused || wt.isCurrent);
    const hasActiveAgent = Array.isArray(wt.activeAgents) && wt.activeAgents.length > 0;

    const wtCell = el("td", {}, [
      el("div", { class: "lm-wt-title-line" }, [
        hasActiveAgent ? el("span", { class: "lm-wt-dot", title: "실행 중" }) : null,
        el("span", { text: wt.orcaName || wt.label || wt.path }),
        wt.branch ? el("span", { class: "lm-wt-branch", text: wt.branch }) : null,
        isCurr ? el("span", { class: "lm-pill lm-pill--leak", text: "현재" }) : null,
      ]),
      el("div", { class: "lm-wt-path", text: wt.path }),
    ]);

    const agentCells = cols.map((agId) => {
      const a = wt.agents?.[agId];
      if (!a) {
        return el("td", { class: "lm-cell-agent lm-cell-empty", text: "—" });
      }
      const sub = fmtSubHit(a, minN);
      const mainText =
        a.mainCacheHitRatePct !== null && a.mainCacheHitRatePct !== undefined
          ? `${a.mainCacheHitRatePct}%`
          : "--";
      const causeLine = fmtMissCausesCompact(a);
      const metricLine = `${fmtMissedValue(a, isSub)}`;

      return el("td", { class: "lm-cell-agent" }, [
        el("div", {
          class: `lm-cell-sub${sub.isAlert ? " lm-cell-sub--leak" : sub.isSmall ? " lm-cell-sub--muted" : ""}`,
          text: sub.text,
        }),
        el("div", { class: "lm-cell-main", text: `메인 ${mainText}` }),
        el("div", {
          class: "lm-cell-miss",
          text: causeLine ? `${metricLine} · ${causeLine}` : metricLine,
        }),
      ]);
    });

    rows.push(
      el(
        "tr",
        {
          class: `lm-wt-row${isCurr ? " lm-wt-row--current" : ""}`,
          "aria-expanded": isExpanded ? "true" : "false",
          onClick: () => {
            state.expandedKey = isExpanded ? null : wt.path;
            render();
          },
        },
        [wtCell, ...agentCells],
      ),
    );

    if (isExpanded) {
      rows.push(renderWorktreeDetail(wt, cols, isSub, minN));
    }
  }

  return el("section", {}, [
    el("div", { class: "lm-section-head" }, [
      el("span", {
        class: "lm-section-label",
        text: `워크트리 × 에이전트 (${filtered.length})`,
      }),
      el("span", { class: "lm-basis", text: "행 클릭: 원인·처방 명령" }),
    ]),
    el("div", { class: "lm-table-wrap" }, [
      el("table", { class: "lm-table" }, [thead, el("tbody", {}, rows)]),
    ]),
  ]);
}

function renderJsonImporter() {
  if (!state.showJsonImport) return null;
  return el("section", { class: "lm-box" }, [
    el("div", { class: "lm-box-title", text: "로컬 JSON 리포트 연결" }),
    el("div", {
      class: "lm-status-note",
      text: "터미널에서 `leakmeter report --json` 출력물을 붙여넣어 확인합니다. 원문·절대경로 없이 숫자·라벨만 포함됩니다.",
    }),
    el("textarea", {
      class: "lm-textarea",
      placeholder: '{ "schemaVersion": 1, "agents": [...], "worktrees": [...] }',
      value: state.jsonDraft,
      onInput: (ev) => {
        state.jsonDraft = ev.target.value;
      },
    }),
    state.jsonError ? el("div", { class: "lm-error", text: state.jsonError }) : null,
    el("div", { class: "lm-header-actions" }, [
      el("button", {
        type: "button",
        class: "lm-btn lm-btn--active",
        text: "불러오기",
        onClick: () => {
          try {
            const parsed = JSON.parse(state.jsonDraft);
            if (!parsed || !Array.isArray(parsed.agents) || !Array.isArray(parsed.worktrees)) {
              state.jsonError = "유효한 leakmeter report --json 형식이 아닙니다.";
              render();
              return;
            }
            state.report = parsed;
            state.error = null;
            state.isManualSnapshot = true;
            state.showJsonImport = false;
            state.jsonError = null;
            render();
          } catch (err) {
            state.jsonError = `JSON 파싱 오류: ${err.message}`;
            render();
          }
        },
      }),
      el("button", {
        type: "button",
        class: "lm-btn",
        text: "명령 복사",
        onClick: () => copyText("leakmeter report --json --agent all"),
      }),
    ]),
  ]);
}

function renderErrorBox() {
  if (!state.error) return null;
  const isMissing = state.error.errorCode === "cli_missing";
  return el("section", { class: "lm-box" }, [
    el("div", {
      class: "lm-box-title",
      text: isMissing
        ? "로컬 leakmeter CLI를 찾지 못했습니다"
        : "리포트를 불러오지 못했습니다",
    }),
    el("div", {
      class: "lm-status-note",
      text: isMissing
        ? "Orca 워커는 로컬에 설치된 leakmeter report --json만 실행합니다(외부 전송 0). 아래 명령으로 설치하거나 'JSON 연결'로 출력물을 붙여넣으세요."
        : state.error.message,
    }),
    el("div", { class: "lm-detail-actions" }, [
      el("code", { class: "lm-cmd", text: "npm i -g leakmeter" }),
      el("button", {
        type: "button",
        class: "lm-btn",
        text: "설치 명령 복사",
        onClick: () => copyText("npm i -g leakmeter"),
      }),
      el("button", {
        type: "button",
        class: "lm-btn",
        text: "JSON 직접 붙여넣기",
        onClick: () => {
          state.showJsonImport = true;
          render();
        },
      }),
    ]),
  ]);
}

function render() {
  rootEl.textContent = "";
  rootEl.appendChild(renderHeader(state.report));

  if (state.toast) {
    rootEl.appendChild(el("div", { class: "lm-toast", text: state.toast }));
  }

  rootEl.appendChild(renderToolbar());

  const jsonBox = renderJsonImporter();
  if (jsonBox) rootEl.appendChild(jsonBox);

  if (state.report) {
    const limitStrip = renderLimitStrip(state.report);
    if (limitStrip) rootEl.appendChild(limitStrip);
    const agentSummary = renderAgentSummary(state.report);
    if (agentSummary) rootEl.appendChild(agentSummary);
    rootEl.appendChild(renderWorktreeMatrix(state.report));
  } else if (state.error) {
    rootEl.appendChild(renderErrorBox());
  } else {
    rootEl.appendChild(
      el("div", { class: "lm-box" }, [
        el("div", { class: "lm-status-note", text: "로컬 캐시 로그 계량 중…" }),
      ]),
    );
  }

  rootEl.appendChild(
    el("footer", { class: "lm-footer" }, [
      el("span", { text: "0-upload local · 첫 턴 제외 · 원문 미수집" }),
      el("span", {
        text:
          state.report?.parseDurationMs !== undefined
            ? `${state.report.parseDurationMs}ms · schema v${state.report.schemaVersion ?? 1}`
            : "Orca plugin v0.1.0",
      }),
    ]),
  );
}

async function fetchReport() {
  const orca = window.orca;
  if (!orca || !orca.plugin || typeof orca.plugin.request !== "function") {
    state.loading = false;
    state.error = {
      errorCode: "host_missing",
      message: "Orca plugin bridge (window.orca.plugin.request) not available.",
    };
    render();
    return;
  }

  state.loading = true;
  state.isManualSnapshot = false;
  render();

  try {
    const res = await orca.plugin.request(
      "leakmeter.report",
      {
        days: state.days,
        agent: "all",
        scope: state.scope,
      },
      { timeoutMs: 25_000 },
    );
    if (res?.focusedWorkspace !== undefined) {
      state.focusedWorkspace = res.focusedWorkspace;
    }
    if (res?.ok && res.report) {
      state.report = res.report;
      state.error = null;
    } else {
      state.report = null;
      state.error = {
        errorCode: res?.errorCode ?? "cli_failed",
        message: res?.message ?? "Failed to read leakmeter report.",
      };
    }
  } catch (err) {
    state.error = {
      errorCode: err?.code ?? "request_failed",
      message: err?.message ?? String(err),
    };
  } finally {
    state.loading = false;
    render();
  }
}

function initHostListeners() {
  const orca = window.orca;
  if (!orca) return;

  if (typeof orca.on === "function") {
    try {
      orca.on("theme", (payload) => {
        const scheme = payload?.colorScheme;
        if (scheme === "dark") {
          document.documentElement.classList.add("dark");
          document.documentElement.classList.remove("light");
        } else if (scheme === "light") {
          document.documentElement.classList.add("light");
          document.documentElement.classList.remove("dark");
        }
      });
    } catch {
      // ignore if unsupported
    }

    try {
      orca.on("workspace.changed", () => {
        if (state.scope === "current") {
          void fetchReport();
        }
      });
    } catch {
      // ignore if unconsented
    }
  }

  if (orca.plugin && typeof orca.plugin.on === "function") {
    try {
      orca.plugin.on("leakmeter.refreshRequested", () => {
        void fetchReport();
      });
    } catch {
      // ignore
    }
  }
}

initHostListeners();
render();
void fetchReport();
