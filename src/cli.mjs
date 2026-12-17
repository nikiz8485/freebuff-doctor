#!/usr/bin/env node
// freebuff-doctor: check and repair Freebuff MCP configuration problems.
// Commands: doctor [--fix], sync-global, wrap-remote, help

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

function readJson(file) {
  if (!fs.existsSync(file)) return { exists: false, data: null, error: null };
  const raw = fs.readFileSync(file, "utf8");
  try {
    return { exists: true, data: JSON.parse(raw), error: null };
  } catch (err) {
    return { exists: true, data: null, error: err.message };
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function configPaths(cwd = process.cwd()) {
  const home = os.homedir();
  return [
    { scope: "project", path: path.join(cwd, ".agents", "mcp.json") },
    { scope: "parent", path: path.join(path.dirname(cwd), ".agents", "mcp.json") },
    { scope: "home", path: path.join(home, ".agents", "mcp.json") },
  ];
}

// ---------- doctor ----------

function cmdDoctor(options = {}) {
  const fix = Boolean(options.fix);
  const problems = [];
  const warnings = [];
  const infos = [];
  const fixed = [];
  const home = os.homedir();
  const dirtyFiles = new Map();

  // 1. Read and validate all config files in Freebuff's load order.
  const files = configPaths();
  let anyServers = false;
  let projectServers = [];
  let homeServers = [];
  let localServers = [];

  for (const { scope, path: file } of files) {
    const res = readJson(file);
    if (!res.exists) continue;
    if (res.error) {
      problems.push(`${file}: invalid JSON (${res.error}). Freebuff skips this file.`);
      continue;
    }
    const servers = res.data?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      warnings.push(`${file}: no "mcpServers" object found.`);
      continue;
    }
    const names = Object.keys(servers);
    if (names.length === 0) continue;
    anyServers = true;
    if (scope === "project") projectServers = names;
    if (scope === "project" || scope === "parent") localServers = [...localServers, ...names];
    if (scope === "home") homeServers = names;

    for (const [name, def] of Object.entries(servers)) {
      if (!def || typeof def !== "object") {
        problems.push(`${file}: server "${name}" is not an object.`);
        continue;
      }

      // Missing env vars make Freebuff skip the whole file silently (documented CLI behavior).
      if (def.env && typeof def.env === "object") {
        for (const [key, value] of Object.entries(def.env)) {
          if (typeof value === "string" && value.startsWith("$")) {
            const varName = value.slice(1);
            if (!process.env[varName]) {
              problems.push(
                `${file}: server "${name}" env ${key} uses $${varName}, but it is not set. Freebuff skips the whole file.`
              );
            }
          }
        }
      }

      // Legacy SSE is rejected by Desktop.
      const transport = String(def.type || def.transport || "").toLowerCase();
      const url = typeof def.url === "string" ? def.url : "";
      if (transport === "sse" || /\/sse\/?($|\?)/i.test(url)) {
        warnings.push(
          `${file}: server "${name}" looks like legacy SSE. Desktop rejects it; use a streamable HTTP url or stdio command.`
        );
      }

      // Relative script paths break when Freebuff starts the server elsewhere.
      if (Array.isArray(def.args)) {
        const base = scope === "home" ? home : path.dirname(path.dirname(file));
        for (let i = 0; i < def.args.length; i++) {
          const a = def.args[i];
          if (typeof a === "string" && (a.startsWith("./") || a.startsWith("../"))) {
            const abs = path.resolve(base, a);
            if (fs.existsSync(abs)) {
              if (fix) {
                def.args[i] = abs;
                dirtyFiles.set(file, res.data);
                fixed.push(`${file}: server "${name}" arg "${a}" -> ${abs}`);
              } else {
                warnings.push(
                  `${file}: server "${name}" arg "${a}" is relative. Freebuff docs say to use absolute paths. Run: freebuff-doctor doctor --fix`
                );
              }
            } else {
              warnings.push(
                `${file}: server "${name}" arg "${a}" is relative, and ${abs} does not exist. Freebuff docs say to use absolute paths.`
              );
            }
          }
        }
      }
    }
  }

  if (dirtyFiles.size > 0) {
    for (const [file, data] of dirtyFiles) writeJson(file, data);
  }

  // 2. Home config overrides project config with the same name (documented).
  const shadowed = localServers.filter((n) => homeServers.includes(n));
  if (shadowed.length > 0) {
    warnings.push(
      `~/.agents/mcp.json overrides project entries with the same name: ${shadowed.join(", ")}. Later files win in Freebuff.`
    );
  }

  // 3. Desktop ignores the project-level config and needs approval state in its sidecar.
  if (projectServers.length > 0) {
    infos.push(
      `Project-level servers (${projectServers.join(", ")}) work in the Freebuff CLI, but Desktop reads only ~/.agents/mcp.json (issue #1627).`
    );
  }

  // Remote URL servers: Desktop 0.0.206-0.208 does not open a browser for OAuth sign-in (issue #1776).
  for (const { path: file } of files) {
    const res = readJson(file);
    const servers = res.data?.mcpServers;
    if (!servers || typeof servers !== "object") continue;
    for (const [name, def] of Object.entries(servers)) {
      if (def && typeof def.url === "string" && def.url) {
        infos.push(
          `Remote server "${name}" (${file}) uses a url. If Desktop says it requires sign-in and no browser opens (issue #1776), run: freebuff-doctor wrap-remote ${name} --write`
        );
      }
    }
  }

  if (anyServers) {
    const sidecar = readJson(path.join(home, ".freebuff", "mcp.json"));
    if (!sidecar.exists) {
      infos.push(
        "No ~/.freebuff/mcp.json (Desktop approval state). Desktop builds without the Integrations > Custom panel cannot approve servers (issue #1627). Workaround: use the freebuff CLI."
      );
    } else if (sidecar.error) {
      problems.push(`~/.freebuff/mcp.json: invalid JSON (${sidecar.error}).`);
    }
  }

  // 4. Is the freebuff CLI on PATH?
  const cli = spawnSync(process.platform === "win32" ? "where" : "which", ["freebuff"], {
    encoding: "utf8",
  });
  if (cli.status !== 0) {
    infos.push("The freebuff CLI is not on PATH. Install it with: npm i -g freebuff");
  }

  if (problems.length === 0 && warnings.length === 0 && infos.length === 0 && fixed.length === 0) {
    console.log("No problems found.");
  }
  for (const f of fixed) console.log(`FIXED    ${f}`);
  for (const p of problems) console.log(`PROBLEM  ${p}`);
  for (const w of warnings) console.log(`WARN     ${w}`);
  for (const i of infos) console.log(`INFO     ${i}`);
  if (problems.length > 0) process.exitCode = 1;
}

// ---------- sync-global ----------

// Desktop reads only ~/.agents/mcp.json (issue #1627). Copy project and parent
// server definitions there so Desktop and the CLI see the same servers.
function cmdSyncGlobal(args) {
  const overwrite = args.includes("--overwrite");
  const dryRun = args.includes("--dry-run");
  const homeFile = path.join(os.homedir(), ".agents", "mcp.json");
  const homeRes = readJson(homeFile);
  if (homeRes.error) {
    console.error(`Cannot read ${homeFile}: ${homeRes.error}`);
    console.error("Fix or remove the broken file first. No changes were made.");
    process.exitCode = 1;
    return;
  }
  const homeData = homeRes.data || {};
  if (typeof homeData.mcpServers !== "object" || homeData.mcpServers === null) {
    homeData.mcpServers = {};
  }

  let copied = 0;
  let skipped = 0;
  for (const { scope, path: file } of configPaths()) {
    if (scope === "home") continue;
    const res = readJson(file);
    const servers = res.data?.mcpServers;
    if (!servers || typeof servers !== "object") continue;
    for (const [name, def] of Object.entries(servers)) {
      const existing = homeData.mcpServers[name];
      if (existing && JSON.stringify(existing) === JSON.stringify(def)) continue;
      if (existing && !overwrite) {
        skipped++;
        console.log(`skip ${name}: different definition already in ~/.agents/mcp.json (use --overwrite)`);
        continue;
      }
      homeData.mcpServers[name] = def;
      copied++;
      console.log(`${dryRun ? "would copy" : "copied"} ${name} from ${file}`);
    }
  }

  if (dryRun) {
    console.log("Dry run: no files changed.");
    return;
  }
  if (copied > 0) {
    writeJson(homeFile, homeData);
    console.log(`\nSynced ${copied} server(s) to ${homeFile}. Desktop reads only this file; the CLI reads it too.`);
  } else if (skipped === 0) {
    console.log("Nothing to sync.");
  }
}

// ---------- wrap-remote ----------

function findServerConfig(name, cwd = process.cwd()) {
  for (const { scope, path: file } of configPaths(cwd)) {
    const res = readJson(file);
    if (res.exists && res.data?.mcpServers?.[name]) {
      return { scope, file, res, def: res.data.mcpServers[name] };
    }
  }
  return null;
}

function cmdWrapRemote(args) {
  const name = args.find((a) => !a.startsWith("--"));
  if (!name) {
    console.error("Usage: freebuff-doctor wrap-remote <server-name> [--write]");
    process.exitCode = 1;
    return;
  }
  const found = findServerConfig(name);
  if (!found) {
    console.error(`Server "${name}" was not found in any mcp.json.`);
    process.exitCode = 1;
    return;
  }
  if (typeof found.def?.url !== "string" || !found.def.url) {
    console.error(`Server "${name}" in ${found.file} has no "url". Nothing to wrap.`);
    process.exitCode = 1;
    return;
  }

  // Workaround from issue #1776: Desktop does not open the browser for OAuth.
  // mcp-remote handles the sign-in through a local stdio bridge.
  const wrapArgs = ["-y", "mcp-remote", found.def.url];
  if (found.def.headers && typeof found.def.headers === "object") {
    for (const [key, value] of Object.entries(found.def.headers)) {
      wrapArgs.push("--header", `${key}: ${value}`);
    }
  }
  const entry = {
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    args: wrapArgs,
  };
  if (found.def.env) entry.env = found.def.env;

  if (!args.includes("--write")) {
    console.log(JSON.stringify({ mcpServers: { [name]: entry } }, null, 2));
    console.log("");
    console.log("Add --write to replace the server in " + found.file + " with this stdio bridge.");
    return;
  }

  found.res.data.mcpServers[name] = entry;
  writeJson(found.file, found.res.data);
  console.log(`Replaced "${name}" in ${found.file} with an mcp-remote stdio bridge.`);
  console.log("Next: start Freebuff. On first start npx downloads mcp-remote and opens the browser for sign-in.");
}

// ---------- main ----------

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "doctor":
    cmdDoctor({ fix: rest.includes("--fix") });
    break;
  case "sync-global":
    cmdSyncGlobal(rest);
    break;
  case "wrap-remote":
    cmdWrapRemote(rest);
    break;
  default:
    console.log(
      [
        "freebuff-doctor - check and repair Freebuff MCP configuration",
        "",
        "Usage:",
        "  freebuff-doctor doctor [--fix]",
        "  freebuff-doctor sync-global [--overwrite] [--dry-run]",
        "  freebuff-doctor wrap-remote <server-name> [--write]",
      ].join("\n")
    );
}
