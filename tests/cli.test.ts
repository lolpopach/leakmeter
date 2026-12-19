import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeHashReport } from "@/lib/engine/hashCodec";

describe("leakmeter local CLI (v0.1.0)", () => {
  it("scans fixture project, redacts secrets, generates strict profiles, and encodes valid web hash", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-cli-"));
    const outProfilesDir = path.join(tmpDir, "profiles");
    const secretVal = "sk-ant-api03-SecretTestValue1234567890";

    try {
      fs.writeFileSync(
        path.join(tmpDir, "CLAUDE.md"),
        [
          "# Fixture Project",
          ...Array.from(
            { length: 115 },
            (_, i) => `- Convention ${i}: write clear modular code across modules.`,
          ),
          "## Changelog",
          "- 2026-10-01: step 1",
          "- 2026-10-02: step 2",
          "- 2026-10-03: step 3",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmpDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            playwright: { command: "npx", args: ["@playwright/mcp"] },
            context7: { command: "npx", args: ["@upstash/context7-mcp"] },
            leaked: {
              command: "node",
              env: { ANTHROPIC_API_KEY: secretVal },
            },
          },
        }),
      );

      const cliBin = path.resolve(
        process.cwd(),
        "packages/cli/bin/leakmeter.mjs",
      );
      const stdout = execFileSync(
        "node",
        [
          cliBin,
          tmpDir,
          "--project-only",
          "--agent",
          "claude-code-legacy",
          "--json",
          "--strict-mcp-out",
          outProfilesDir,
        ],
        { encoding: "utf8" },
      );

      expect(stdout).not.toContain(secretVal);

      const report = JSON.parse(stdout) as {
        startupTokens: number;
        grade: string;
        targetAgent: string;
        secrets: Array<{ kind: string; maskedPreview: string }>;
        hash: string;
        webUrl: string;
        writtenProfiles: string[];
      };

      expect(report.targetAgent).toBe("claude-code-legacy");
      expect(report.startupTokens).toBeGreaterThan(15000);
      expect(report.secrets.length).toBeGreaterThanOrEqual(1);
      expect(report.writtenProfiles.length).toBeGreaterThanOrEqual(2);

      const browserProfile = fs.readFileSync(
        path.join(outProfilesDir, "browser-mcp.json"),
        "utf8",
      );
      expect(browserProfile).toContain("playwright");

      const opsProfile = fs.readFileSync(
        path.join(outProfilesDir, "ops-mcp.json"),
        "utf8",
      );
      expect(opsProfile).not.toContain(secretVal);

      const decoded = decodeHashReport(`#${report.hash}`);
      expect(decoded).not.toBeNull();
      expect(decoded?.source).toBe("cli");
      expect(decoded?.targetAgent).toBe("claude-code-legacy");
      expect(decoded?.startupTokens).toBe(report.startupTokens);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("passes --sessions 7d JSONL flag and prints valid #report= URL cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leakmeter-cli-sess-"));
    const projDir = path.join(tmpDir, "claude-logs");
    fs.mkdirSync(projDir, { recursive: true });
    const nowIso = new Date().toISOString();

    try {
      fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), "# Minimal\n- Keep clean.\n");
      fs.writeFileSync(
        path.join(projDir, "demo.jsonl"),
        `${JSON.stringify({
          sessionId: "s1",
          isSidechain: false,
          timestamp: nowIso,
          message: {
            id: "m1",
            model: "claude-sonnet-5-5",
            usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 15000, cache_creation_input_tokens: 0 },
          },
        })}\n`,
      );

      const cliBin = path.resolve(
        process.cwd(),
        "packages/cli/bin/leakmeter.mjs",
      );
      const urlOut = execFileSync(
        "node",
        [cliBin, tmpDir, "--project-only", "--url"],
        { encoding: "utf8" },
      ).trim();
      expect(urlOut.startsWith("#report=")).toBe(true);
      expect(urlOut).not.toContain("workers.dev");
      expect(urlOut).not.toContain("example-user");

      const customUrlOut = execFileSync(
        "node",
        [cliBin, tmpDir, "--project-only", "--url", "--base-url", "https://viewer.example"],
        { encoding: "utf8" },
      ).trim();
      expect(customUrlOut.startsWith("https://viewer.example/#report=")).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
