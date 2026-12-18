import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Standalone CLI npm packaging integrity", () => {
  it("bundles an exact copy of shared/mcp-catalog.json inside packages/cli/data/", () => {
    const shared = fs.readFileSync(
      path.resolve(process.cwd(), "shared/mcp-catalog.json"),
      "utf8",
    );
    const bundled = fs.readFileSync(
      path.resolve(process.cwd(), "packages/cli/data/mcp-catalog.json"),
      "utf8",
    );
    const pkg = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "packages/cli/package.json"),
        "utf8",
      ),
    ) as {
      name: string;
      version: string;
      bin: Record<string, string>;
      files: string[];
      license: string;
      keywords: string[];
    };

    expect(bundled).toBe(shared);
    expect(pkg.name).toBe("leakmeter");
    expect(
      fs.readFileSync(path.resolve(process.cwd(), "packages/cli/bin/leakmeter.mjs"), "utf8"),
    ).toContain(`const VERSION = "${pkg.version}";`);
    expect(pkg.license).toBe("MIT");
    expect(pkg.bin.leakmeter).toBe("./bin/leakmeter.mjs");
    expect(pkg.files).toContain("data/");
    expect(pkg.keywords).toEqual(
      expect.arrayContaining(["claude-code", "statusline", "prompt-cache", "ttl"]),
    );
    expect(
      fs.existsSync(path.resolve(process.cwd(), "packages/cli/README.md")),
    ).toBe(true);
  });
});
