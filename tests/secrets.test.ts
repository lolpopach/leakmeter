import { describe, expect, it } from "vitest";
import {
  anonymizePath,
  maskSecretValue,
  redactSensitiveText,
  scanSecrets,
} from "@/lib/engine/secrets";

describe("secrets scanner and redactor (v3.0)", () => {
  it("detects common and 2026 provider keys (incl. Gemini, npm, Bearer) and masks previews", () => {
    const sample = [
      "OPENAI_KEY=sk-proj-abc12345678901234567890",
      "ANTHROPIC_API_KEY=sk-ant-api03-1234567890abcdef123456",
      "GITHUB_TOKEN=ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ",
      "GEMINI_API_KEY=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe",
      "NPM_TOKEN=npm_1234567890abcdefghijklmnopqrstuvwxyz",
      "Authorization: Bearer cf_live_9876543210abcdef9876543210",
      "AWS=AKIA1234567890ABCDEF",
      "STRIPE=sk_live_1234567890abcdef1234",
      "SLACK=xoxb-1234567890-123456789012-abcdef",
    ].join("\n");

    const findings = scanSecrets(sample, ".mcp.json");
    expect(findings.length).toBeGreaterThanOrEqual(9);
    for (const f of findings) {
      expect(f.maskedPreview).toContain("••••");
    }
  });

  it("produces 0 false positives on placeholders, checksums, and EXAMPLE/FAKE tokens", () => {
    const safe = [
      'API_KEY="${MY_API_KEY}"',
      "SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_key_here",
      "DATABASE_URL=process.env.DATABASE_URL",
      "GITHUB_TOKEN=ghp_ExampleFakeTokenForDemo1234567890abcd",
      "SHA256_ACCESS_KEY=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ].join("\n");

    expect(scanSecrets(safe, "CLAUDE.md")).toHaveLength(0);
  });

  it("anonymizes macOS, Linux, and Windows home paths", () => {
    expect(anonymizePath("/Users/alice/dev/project/CLAUDE.md")).toBe(
      "~/dev/project/CLAUDE.md",
    );
    expect(anonymizePath("/home/bob/.claude.json")).toBe("~/.claude.json");
    expect(anonymizePath("C:\\Users\\carol\\repo\\.mcp.json")).toBe(
      "~\\repo\\.mcp.json",
    );
  });

  it("redacts sensitive values and paths inline", () => {
    const raw =
      "Path /Users/alice/app uses token ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ";
    const redacted = redactSensitiveText(raw);
    expect(redacted).not.toContain("alice");
    expect(redacted).not.toContain("ghp_9xK2mP7qR4vW8zL1nB6cT3yF5hJ0dS4aE8uQ");
    expect(redacted).toContain("[REDACTED:");
    expect(maskSecretValue("hunter2hunter")).toBe("••••••"); // no character of it
  });

  it("detects PEM private keys and JWT bearer tokens accurately", () => {
    const pemJwt = [
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "JWT=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ].join("\n");
    const found = scanSecrets(pemJwt, "CLAUDE.md");
    expect(found.some((f) => f.kind === "Private Key Block")).toBe(true);
    expect(found.some((f) => f.kind === "JWT Bearer Token")).toBe(true);
  });
});
