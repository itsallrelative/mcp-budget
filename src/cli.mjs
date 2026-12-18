import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { resolveConfigPath, loadMcpServers } from './config-path.mjs';
import { probeAllServers } from './probe.mjs';
import { analyzeResults, generateRecommendations } from './analyze.mjs';
import { formatReport } from './format.mjs';

const PKG_VERSION = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

const HELP_TEXT = `mcp-budget v${PKG_VERSION}
Audit MCP server configs for context-window token usage, bloated schemas, and duplicate tools.

Usage:
  mcp-budget [options]

Options:
  -c, --config <path>       Path to MCP config JSON (auto-detected by default)
  -t, --timeout <ms>        Per-server probe timeout in ms (default: 8000)
  -w, --warn-tool <tokens>  Flag tools exceeding this token count (default: 1000)
      --top <n>             Show top N heaviest tools across all servers
      --max-tokens <n>      Exit with code 1 if total estimated tokens exceed N
      --pct [tokens]        Context window size for % share (default: 200000)
      --suggest-trim        Include a quick server-trim suggestion
      --no-tips             Suppress the "Ways to Save" recommendations section
      --json                Output machine-readable JSON
  -h, --help                Show this help message
  -v, --version             Show version number

Auto-detected config paths (in order):
  ./.mcp.json
  ~/.gemini/config/mcp_config.json
  ~/.gemini/antigravity/mcp_config.json
  ~/.cursor/mcp.json
  Claude Desktop config`;

/**
 * Parses a positive integer CLI option.
 * @param {string | undefined} raw
 * @param {string} flagName
 * @param {number | undefined} fallback
 * @returns {number | undefined}
 */
function parseIntOption(raw, flagName, fallback) {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flagName}: "${raw}" (expected non-negative integer)`);
  }
  return parsed;
}

/**
 * Normalizes `--pct` when passed without an explicit value so parseArgs accepts it.
 * @param {string[]} argv
 * @returns {string[]}
 */
function normalizePctArg(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pct') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        out.push('--pct=200000');
        continue;
      }
    }
    out.push(arg);
  }
  return out;
}

/**
 * Runs the mcp-budget CLI.
 * @param {string[]} argv
 * @param {object} [io]
 * @param {(text: string) => void} [io.stdout]
 * @param {(text: string) => void} [io.stderr]
 * @returns {Promise<number>}
 */
export async function run(
  argv,
  {
    stdout = (s) => process.stdout.write(`${s}\n`),
    stderr = (s) => process.stderr.write(`${s}\n`),
  } = {},
) {
  let values;
  try {
    ({ values } = parseArgs({
      args: normalizePctArg(argv),
      options: {
        config: { type: 'string', short: 'c' },
        timeout: { type: 'string', short: 't' },
        'warn-tool': { type: 'string', short: 'w' },
        top: { type: 'string' },
        'max-tokens': { type: 'string' },
        pct: { type: 'string' },
        'suggest-trim': { type: 'boolean', default: false },
        'no-tips': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    stderr(`Error: ${err.message}`);
    stderr('Run "mcp-budget --help" for usage.');
    return 1;
  }

  if (values.help) {
    stdout(HELP_TEXT);
    return 0;
  }

  if (values.version) {
    stdout(PKG_VERSION);
    return 0;
  }

  let timeout;
  let warnTool;
  let top;
  let maxTokens;
  let contextWindow;
  let resolved;
  let servers;

  try {
    timeout = parseIntOption(values.timeout, '--timeout', 8000);
    warnTool = parseIntOption(values['warn-tool'], '--warn-tool', 1000);
    top = parseIntOption(values.top, '--top', 0);
    maxTokens = parseIntOption(values['max-tokens'], '--max-tokens', undefined);
    contextWindow = parseIntOption(values.pct, '--pct', 200000);
    if (contextWindow === 0) {
      throw new Error('Invalid value for --pct: "0" (expected positive integer)');
    }

    resolved = resolveConfigPath({ configPath: values.config });
    servers = loadMcpServers(resolved.path);
  } catch (err) {
    stderr(`Error: ${err.message}`);
    return 1;
  }

  if (servers.length === 0) {
    if (values.json) {
      stdout(
        JSON.stringify(
          {
            configPath: resolved.path,
            servers: [],
            skipped: [],
            errors: [],
            totalTools: 0,
            totalTokens: 0,
            duplicates: [],
            oversizedTools: [],
            topTools: [],
            warnToolThreshold: warnTool,
            contextWindow,
            contextWindowPct: 0,
            recommendations: [],
          },
          null,
          2,
        ),
      );
    } else {
      stdout(`No MCP servers found in ${resolved.path}`);
    }
    return 0;
  }

  const probeResults = await probeAllServers(servers, {
    timeout,
    version: PKG_VERSION,
  });
  const analysis = analyzeResults(probeResults, { warnTool });
  const recommendations = generateRecommendations(analysis, {
    maxTokens,
    suggestTrim: values['suggest-trim'],
  });
  const contextWindowPct = Number(
    ((analysis.totalTokens / contextWindow) * 100).toFixed(1),
  );
  const budgetExceeded =
    typeof maxTokens === 'number' && analysis.totalTokens > maxTokens;

  if (values.json) {
    stdout(
      JSON.stringify(
        {
          configPath: resolved.path,
          ...analysis,
          contextWindow,
          contextWindowPct,
          recommendations,
          maxTokens: maxTokens ?? null,
          budgetExceeded,
        },
        null,
        2,
      ),
    );
  } else {
    stdout(
      formatReport(analysis, {
        top,
        maxTokens,
        contextWindow,
        recommendations,
        noTips: values['no-tips'],
      }),
    );
  }

  return budgetExceeded ? 1 : 0;
}
