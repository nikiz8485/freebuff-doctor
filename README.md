# freebuff-doctor

A Freebuff add-on that checks your MCP configuration for known problems and repairs the
safe ones. Zero dependencies, Node.js ≥ 18.

## Why / researched problems

Status: December 2026, Freebuff Desktop 0.0.201–0.0.211, CLI 0.2.x.

| Problem | Source |
| --- | --- |
| Desktop builds from 0.0.201 on ship the MCP backend but have no "Integrations → Custom" panel. Servers in `~/.agents/mcp.json` stay at `awaiting_launch_approval`, so the agent gets no MCP tools. Workaround: the Freebuff CLI. | [Issue #1627](https://github.com/CodebuffAI/freebuff/issues/1627) |
| Desktop reads only `~/.agents/mcp.json`, not `.agents/mcp.json` in the project. The CLI reads both. | [Issue #1627](https://github.com/CodebuffAI/freebuff/issues/1627), [Docs](https://docs.freebuff.page/mcp-servers) |
| The home config `~/.agents/mcp.json` silently overrides a server with the same name from the project. | [Docs: MCP servers](https://docs.freebuff.page/mcp-servers) |
| If a `$VAR` environment variable in `env` is missing, Freebuff silently skips the whole file. | [Docs: MCP servers](https://docs.freebuff.page/mcp-servers) |
| Desktop rejects the legacy SSE transport. | [Issue #1627](https://github.com/CodebuffAI/freebuff/issues/1627) |
| Desktop shows "requires you to sign in" for a remote MCP server, but never opens the browser for OAuth. Workaround: run it through `npx -y mcp-remote <url>` as a stdio server. | [Issue #1776](https://github.com/CodebuffAI/freebuff/issues/1776) |
| Relative script paths in `args` break when Freebuff starts the server from another directory. Docs require absolute paths. | [Docs: MCP servers](https://docs.freebuff.page/mcp-servers) |

## Commands

```bash
# Check all config files in Freebuff's load order
node src/cli.mjs doctor

# Also repair safe things: make existing relative args absolute
node src/cli.mjs doctor --fix

# Preview / copy project and parent server definitions to ~/.agents/mcp.json
node src/cli.mjs sync-global --dry-run
node src/cli.mjs sync-global

# Replace a remote url server with an mcp-remote stdio bridge (issue #1776)
node src/cli.mjs wrap-remote vcr-direct           # preview JSON
node src/cli.mjs wrap-remote vcr-direct --write   # replace in its mcp.json
```

## What `doctor` checks

- Invalid JSON in `.agents/mcp.json`, `../.agents/mcp.json`, `~/.agents/mcp.json`
- Missing `$VAR` environment variables (Freebuff skips the file otherwise)
- Relative paths in `args` (the docs require absolute paths; `--fix` repairs existing ones)
- Legacy SSE URLs (rejected by Desktop)
- Home config overriding project entries
- Project config present, but Desktop does not read it
- Remote `url` servers and the OAuth workaround command (issue #1776)
- Missing Desktop approval file `~/.freebuff/mcp.json`
- Whether `freebuff` is on `PATH`

Exit code 1 when real problems are found.

## `sync-global`

Desktop reads only `~/.agents/mcp.json`, so `sync-global` copies project and parent server
definitions there. The CLI reads both files. It never overwrites a different definition
with the same name unless you pass `--overwrite`. The home copy then applies to every
project.

## `wrap-remote`

`headers` from the server become `--header` arguments, and `env` is kept. The first start
needs network access because `npx` downloads `mcp-remote`.

## Safety

- `doctor` only reads, except with `--fix` (relative args whose target exists) and the
  explicit write commands `sync-global` and `wrap-remote --write`.
- No approvals are faked: `~/.freebuff/mcp.json` is never written.
- Broken JSON files are reported and left untouched.

## Test

```bash
npm test
```

Tested on Linux with Node 22 against temporary home and project folders.

## Related projects

| Repository | Topic |
| --- | --- |
| [freebuff-ai-bridge](https://github.com/nikiz8485/freebuff-ai-bridge) | MCP bridge from Freebuff to other AIs |
| **freebuff-doctor** (this one) | Check and repair Freebuff MCP configs |
| [freebuff-skills](https://github.com/nikiz8485/freebuff-skills) | List, check and flatten Freebuff skills |
| [freebuff-auto-mode](https://github.com/nikiz8485/freebuff-auto-mode) | Rule engine plus AI reviewer for risky actions |
| [freebuff-clean](https://github.com/nikiz8485/freebuff-clean) | Keeps terminal queries out of the shell prompt |
| [freebuff-acp](https://github.com/nikiz8485/freebuff-acp) | Agent Client Protocol (ACP) server for Freebuff |
| [freebuff-herdr](https://github.com/nikiz8485/freebuff-herdr) | Herdr state and session reporting for Freebuff |
| [freebuff-sandbox](https://github.com/nikiz8485/freebuff-sandbox) | Isolated project copy for risky Freebuff experiments |

## License

MIT – see [LICENSE](LICENSE).
