# mcp-budget

Audit MCP server configs for context-window token usage, bloated tool schemas, and duplicate tool names.

Zero runtime dependencies. Requires Node.js `>= 20`.

![mcp-budget terminal demo](./docs/demo.gif)

## Quickstart

Run directly in any project or against your global MCP config:

```bash
npx mcp-budget
```

Or specify a config file explicitly:

```bash
npx mcp-budget --config ~/.cursor/mcp.json
```

## Example Output

```text
Server            Tools   Est. Tokens   Share   Heaviest Tool
github               26        ~8,420     52%   create_or_update_file (~710)
notion               19        ~5,890     36%   search_pages (~640)
filesystem           11        ~1,940     12%   write_file (~290)
---------------------------------------------------------------------------
Total                56       ~16,250    100%
Context impact: ~16,250 tokens (~8.1% of a 200k window before your first prompt)

Ways to Save:
  - Disabling 'github' saves ~8,420 tokens (52% of total) — move it to a separate profile when not needed.
  - Disabling 'notion' saves ~5,890 tokens (36% of total) — move it to a separate profile when not needed.
```

## Flags

| Flag | Description | Default |
| --- | --- | --- |
| `-c, --config <path>` | Path to MCP config JSON | Auto-detected |
| `-t, --timeout <ms>` | Per-server probe timeout in ms | `8000` |
| `-w, --warn-tool <tokens>` | Flag individual tools above this token count | `1000` |
| `--top <n>` | Show top `n` heaviest tools across all servers | `0` |
| `--max-tokens <n>` | Exit with code `1` if total estimated tokens exceed `n` | — |
| `--pct [tokens]` | Context window size for % impact line | `200000` |
| `--suggest-trim` | Include a quick server-trim suggestion | `false` |
| `--no-tips` | Suppress the "Ways to Save" recommendations section | `false` |
| `--json` | Output machine-readable JSON | `false` |
| `-h, --help` | Show help | — |
| `-v, --version` | Show version | — |

### Auto-detected Configs

When `--config` is omitted, `mcp-budget` checks these paths in order:

1. `./.mcp.json`
2. `~/.gemini/config/mcp_config.json`
3. `~/.gemini/antigravity/mcp_config.json`
4. `~/.cursor/mcp.json`
5. Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%/Claude/claude_desktop_config.json` on Windows, `~/.config/Claude/claude_desktop_config.json` on Linux)

## Notes

- **Approximate token counts:** Token estimates use `Math.ceil(JSON.stringify(tool).length / 4)` (`~chars/4`). Actual tokenizer counts vary slightly by model.
- **Remote / HTTP servers:** Only stdio MCP servers (`command`) are spawned and probed; remote URL servers and disabled servers are skipped cleanly and listed under warnings.

---

Maintained by [KC Dev Company](https://kcdevcompany.com/tools) — open-source developer tooling, custom software, and workflow automation in Kansas City. Also check out [antigravity-mcp-setup](https://github.com/itsallrelative/Antigravity-MCP-Setup) · [mcp-budget](https://github.com/itsallrelative/mcp-budget) · [agy-quota](https://github.com/itsallrelative/agy-quota).

