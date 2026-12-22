import fs from "node:fs";

const COMMON = {
  flags: "-h --help --json --project-only --color --no-color",
  values: "--lang --days --home-dir --claude-projects-dir",
};
const AGENT_VALUES = "--agent --mode --codex-sessions-dir --opencode-dir --cache-dir";

const SPECS = {
  init: {
    flags: `${COMMON.flags} -y --yes --apply --global --prune-unused-skills --include-low-impact --no-statusline --no-skill --project-skill --api`,
    values: `${COMMON.values} ${AGENT_VALUES}`,
    conflicts: [["--project-only", "--global"]],
  },
  fix: {
    flags: `${COMMON.flags} --plan --dry-run -i --interactive --apply --global --prune-unused-skills --include-low-impact --undo --api`,
    values: `${COMMON.values} ${AGENT_VALUES}`,
    conflicts: [
      ["--undo", "--plan", "--dry-run", "--apply", "-i", "--interactive"],
      ["--plan", "--apply", "-i", "--interactive"],
      ["--dry-run", "--apply", "-i", "--interactive"],
      ["--apply", "-i", "--interactive"],
      ["--project-only", "--global"],
    ],
  },
  skills: {
    flags: `${COMMON.flags} --all --include-directory-cache --prune-dry-run`,
    values: `${COMMON.values} --init`,
    conflicts: [["--init", "--prune-dry-run"]],
  },
  doctor: { flags: `${COMMON.flags} --install-skill --project`, values: COMMON.values },
  watch: {
    flags: `${COMMON.flags} --once --api`,
    values: `${COMMON.values} ${AGENT_VALUES} --interval`,
  },
  open: { flags: "-h --help --no-open", values: `${COMMON.values.replace("--days ", "")} --codex-sessions-dir --opencode-dir --cache-dir` },
  report: { flags: `${COMMON.flags} --hide-paths`, values: `${COMMON.values} ${AGENT_VALUES} --cwd`, paths: 0 },
  statusline: {
    flags: `${COMMON.flags} --install`,
    values: "--lang --transcript --session-id --command --home-dir --cache-dir",
    paths: 0,
  },
  scan: {
    flags: `${COMMON.flags} -v --version --apply --include-low-impact --undo --no-baseline --url`,
    values: `${COMMON.values} ${AGENT_VALUES} --base-url --strict-mcp-out --hide`,
    optional: "--sessions",
    conflicts: [["--undo", "--apply"]],
  },
};

const VALUE_RULES = {
  "--lang": /^(?:en|ko)$/,
  "--mode": /^(?:subscriber|api)$/,
  "--days": /^[1-9]\d{0,3}d?$/i,
  "--sessions": /^[1-9]\d{0,3}d?$/i,
  "--interval": /^\d+$/,
  "--hide": /^(?:none|(?:model|breaks|window|clear|mcp|advisor|effort)(?:,(?:model|breaks|window|clear|mcp|advisor|effort))*)$/,
};

/**
 * Checks the arguments of one command before anything runs, so that a typo can never apply
 * something else than what was meant. Returns them with `--name=value` split in two.
 */
export function checkArgs(command, argv) {
  const spec = SPECS[command];
  const flags = new Set(spec.flags.split(" "));
  const values = new Set(spec.values.split(" "));
  const out = [];
  const used = new Set();
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--") {
      out.push("--");
      for (let j = i + 1; j < argv.length; j++) {
        paths.push(argv[j]);
        out.push(argv[j]);
      }
      break;
    }
    const eq = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const name = eq > 0 ? argv[i].slice(0, eq) : argv[i];
    const inline = eq > 0 ? argv[i].slice(eq + 1) : null;
    if (!name.startsWith("-")) {
      paths.push(name);
      out.push(name);
      continue;
    }
    used.add(name);
    out.push(name);
    if (flags.has(name)) {
      if (inline !== null) throw new Error(`${name} does not take a value.`);
      continue;
    }
    const optional = name === spec.optional;
    if (!optional && !values.has(name)) {
      throw new Error(`Unknown option ${name.slice(0, 40)}. See \`leakmeter ${command === "scan" ? "" : `${command} `}--help\`.`);
    }
    let value = inline;
    if (value === null && (!optional || VALUE_RULES[name].test(argv[i + 1] ?? ""))) value = argv[++i];
    if (optional && value === null) continue;
    if (!value || (inline === null && value.startsWith("-"))) throw new Error(`${name} needs a value.`);
    if (VALUE_RULES[name] && !VALUE_RULES[name].test(value)) throw new Error(`${name} does not accept "${value.slice(0, 40)}".`);
    out.push(value);
  }
  if (used.has("-h") || used.has("--help")) return ["--help"];
  if (used.has("-v") || used.has("--version")) return ["--version"];
  for (const group of spec.conflicts ?? []) {
    const other = used.has(group[0]) && group.slice(1).find((o) => used.has(o));
    if (other) throw new Error(`${group[0]} and ${other} cannot be used together.`);
  }
  if (paths.length > (spec.paths ?? 1)) throw new Error(`Unexpected argument "${paths.at(-1).slice(0, 80)}".`);
  for (const p of paths) {
    if (!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`"${p.slice(0, 200)}" is not a folder (or not a leakmeter command).`);
    }
  }
  return out;
}
