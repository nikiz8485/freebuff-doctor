// Tests for freebuff-doctor: doctor checks, --fix, sync-global and wrap-remote.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fb-doctor-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return { root, home, project };
}

function run(home, project, args) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.MISSING_VAR;
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: project,
    encoding: "utf8",
    env,
  });
}

function writeConfig(dir, servers) {
  fs.mkdirSync(path.join(dir, ".agents"), { recursive: true });
  const file = path.join(dir, ".agents", "mcp.json");
  fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2));
  return file;
}

test("clean setup prints no problems", () => {
  const { root, home, project } = setup();
  try {
    const res = run(home, project, ["doctor"]);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /No problems found\./);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("invalid JSON is reported as a problem", () => {
  const { root, home, project } = setup();
  try {
    fs.mkdirSync(path.join(project, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(project, ".agents", "mcp.json"), "{ broken");
    const res = run(home, project, ["doctor"]);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /PROBLEM .*invalid JSON/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing env var, relative arg and remote url are reported; --fix makes args absolute", () => {
  const { root, home, project } = setup();
  try {
    fs.writeFileSync(path.join(project, "server.mjs"), "// server\n");
    const file = writeConfig(project, {
      local: {
        command: "node",
        args: ["./server.mjs"],
        env: { API_KEY: "$MISSING_VAR" },
      },
      remote: { url: "https://example.com/mcp" },
    });

    const check = run(home, project, ["doctor"]);
    assert.equal(check.status, 1);
    assert.match(check.stdout, /PROBLEM .*MISSING_VAR/);
    assert.match(check.stdout, /WARN .*arg "\.\/server\.mjs" is relative/);
    assert.match(check.stdout, /INFO .*Project-level servers/);
    assert.match(check.stdout, /INFO .*wrap-remote remote --write/);

    const fix = run(home, project, ["doctor", "--fix"]);
    assert.match(fix.stdout, /FIXED .*server\.mjs/);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(saved.mcpServers.local.args, [path.join(project, "server.mjs")]);
    assert.equal(saved.mcpServers.remote.url, "https://example.com/mcp");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("home config overriding a project server is a warning", () => {
  const { root, home, project } = setup();
  try {
    writeConfig(project, { shared: { command: "node", args: ["a.js"] } });
    writeConfig(home, { shared: { command: "node", args: ["b.js"] } });
    const res = run(home, project, ["doctor"]);
    assert.match(res.stdout, /WARN .*overrides project entries.*shared/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sync-global dry-run writes nothing, sync-global copies project servers", () => {
  const { root, home, project } = setup();
  try {
    writeConfig(project, { local: { command: "node", args: ["server.js"] } });
    const homeFile = path.join(home, ".agents", "mcp.json");

    const dry = run(home, project, ["sync-global", "--dry-run"]);
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /would copy local/);
    assert.equal(fs.existsSync(homeFile), false);

    const sync = run(home, project, ["sync-global"]);
    assert.equal(sync.status, 0);
    assert.match(sync.stdout, /copied local/);
    const saved = JSON.parse(fs.readFileSync(homeFile, "utf8"));
    assert.deepEqual(saved.mcpServers.local, { command: "node", args: ["server.js"] });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("wrap-remote prints a bridge and --write replaces the server", () => {
  const { root, home, project } = setup();
  try {
    const file = writeConfig(project, {
      remote: {
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer token" },
        env: { MODE: "test" },
      },
    });

    const preview = run(home, project, ["wrap-remote", "remote"]);
    assert.equal(preview.status, 0);
    const previewOut = JSON.parse(preview.stdout.slice(0, preview.stdout.lastIndexOf("}") + 1));
    const args = previewOut.mcpServers.remote.args;
    assert.ok(args.includes("mcp-remote"));
    assert.ok(args.includes("https://example.com/mcp"));
    assert.ok(args.includes("--header"));
    assert.ok(args.includes("Authorization: Bearer token"));

    const write = run(home, project, ["wrap-remote", "remote", "--write"]);
    assert.equal(write.status, 0);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const entry = saved.mcpServers.remote;
    assert.ok(entry.args.includes("mcp-remote"));
    assert.equal(entry.url, undefined);
    assert.deepEqual(entry.env, { MODE: "test" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
