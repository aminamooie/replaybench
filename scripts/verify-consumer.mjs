// Exercise the README against the actual package, without a registry or a source alias.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "replaybench-consumer-"));
const read = (file) => readFileSync(join(root, file), "utf8");
const npm = (cwd, ...args) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args, "--offline", "--ignore-scripts"], {
    cwd,
    env: { ...process.env, npm_config_cache: join(temp, ".cache") },
    encoding: "utf8",
  });
const bin = (name, ...args) =>
  execFileSync(join(root, "node_modules/.bin", name), args, { cwd: temp, encoding: "utf8" });

try {
  const snippet = /<summary>The smallest whole benchmark, in full<\/summary>\s*```ts\n([\s\S]*?)\n```/.exec(
    read("README.md"),
  )?.[1];
  assert.ok(snippet, "README needs a complete TypeScript example");
  assert.equal(
    snippet,
    read("examples/minimal.ts")
      .slice(read("examples/minimal.ts").indexOf("import {"))
      .trim()
      .replace('"../src/index.js"', '"replaybench"'),
    "code drift between README and minimal.ts",
  );
  const [pkg] = JSON.parse(npm(root, "pack", "--json", "--pack-destination", temp));
  for (const [, asset] of read("README.md").matchAll(/(?:src|srcset)="(docs\/figures\/[^"]+)"/g))
    assert.ok(
      pkg.files.some(({ path }) => path === asset),
      `missing asset ${asset}`,
    );
  writeFileSync(join(temp, "package.json"), JSON.stringify({ private: true, type: "module" }));
  writeFileSync(join(temp, "minimal.ts"), snippet + "\n");
  npm(temp, "install", "--no-audit", "--no-fund", "--no-save", join(temp, pkg.filename));
  bin(
    "tsc",
    "--noEmit",
    "--strict",
    "--module",
    "NodeNext",
    "--target",
    "ES2023",
    "--types",
    "node",
    "--typeRoots",
    join(root, "node_modules/@types"),
    "minimal.ts",
  );
  const message = execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), "minimal.ts"], {
    cwd: temp,
    encoding: "utf8",
  });
  assert.match(message, /^1 of 1 delivered, set 1\.0\.0 \([0-9a-f]{12}\), graded by [0-9a-f]{12}\s*$/);
  console.log(`Packed ${pkg.filename}, verified README assets. ${message.trim()}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
