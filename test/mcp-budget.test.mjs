import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveConfigPath } from '../src/config-path.mjs';
import { probeServer } from '../src/probe.mjs';
import {
  analyzeResults,
  estimateToolTokens,
  generateRecommendations,
} from '../src/analyze.mjs';
import { formatReport } from '../src/format.mjs';
import { run } from '../src/cli.mjs';

const MOCK_SERVER_SCRIPT = `
import readline from 'node:readline';

const mode = process.argv[2] || 'normal';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const toolsByMode = {
  alpha: [
    {
      name: 'search_docs',
      description: 'Search documentation pages by keyword.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'create_issue',
      description: 'Create an issue in the tracker.',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
    },
  ],
  beta: [
    {
      name: 'search_docs',
      description: 'Duplicate tool name from beta server.',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    },
    {
      name: 'huge_tool',
      description: 'X'.repeat(600),
      inputSchema: { type: 'object', properties: { payload: { type: 'string' } } },
    },
  ],
};

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-' + mode, version: '1.0.0' },
      },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    if (mode === 'hang') return;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: toolsByMode[mode] || [] },
    }) + '\\n');
  }
});
`;

describe('mcp-budget', () => {
  let tmpDir;
  let mockServerPath;
  let configPath;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-budget-test-'));
    mockServerPath = path.join(tmpDir, 'mock-mcp-server.mjs');
    fs.writeFileSync(mockServerPath, MOCK_SERVER_SCRIPT, 'utf8');

    configPath = path.join(tmpDir, 'mcp.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: {
          alpha: {
            command: process.execPath,
            args: [mockServerPath, 'alpha'],
          },
          beta: {
            command: process.execPath,
            args: [mockServerPath, 'beta'],
          },
          remote_docs: {
            url: 'https://example.com/mcp',
          },
        },
      }),
      'utf8',
    );
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves explicit config path and auto-detects ./.mcp.json', () => {
    const explicit = resolveConfigPath({ configPath });
    assert.equal(explicit.source, 'explicit');
    assert.equal(explicit.path, configPath);

    const localDir = path.join(tmpDir, 'proj');
    fs.mkdirSync(localDir);
    const localMcp = path.join(localDir, '.mcp.json');
    fs.writeFileSync(localMcp, '{}', 'utf8');

    const auto = resolveConfigPath({
      cwd: localDir,
      homeDir: path.join(tmpDir, 'empty-home'),
    });
    assert.equal(auto.source, 'auto');
    assert.equal(auto.path, localMcp);
  });

  it('probes stdio MCP server and skips remote servers', async () => {
    const okRes = await probeServer({
      name: 'alpha',
      command: process.execPath,
      args: [mockServerPath, 'alpha'],
    });
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.tools.length, 2);
    assert.equal(okRes.tools[0].name, 'search_docs');

    const remoteRes = await probeServer({
      name: 'remote_docs',
      url: 'https://example.com/mcp',
    });
    assert.equal(remoteRes.status, 'skipped');
    assert.equal(remoteRes.reason, 'remote');
  });

  it('handles server timeouts cleanly', async () => {
    const res = await probeServer(
      {
        name: 'hanging',
        command: process.execPath,
        args: [mockServerPath, 'hang'],
      },
      { timeout: 150 },
    );
    assert.equal(res.status, 'error');
    assert.equal(res.reason, 'timeout');
  });

  it('calculates token math, duplicates, and oversized tools', () => {
    const toolA = { name: 'dup_tool', description: 'a'.repeat(16) };
    const toolB = { name: 'dup_tool', description: 'b'.repeat(400) };
    assert.equal(
      estimateToolTokens(toolA),
      Math.ceil(JSON.stringify(toolA).length / 4),
    );

    const analysis = analyzeResults(
      [
        { name: 's1', status: 'ok', tools: [toolA] },
        { name: 's2', status: 'ok', tools: [toolB] },
      ],
      { warnTool: 50 },
    );

    assert.equal(analysis.totalTools, 2);
    assert.equal(
      analysis.totalTokens,
      estimateToolTokens(toolA) + estimateToolTokens(toolB),
    );
    assert.deepEqual(analysis.duplicates, [
      {
        name: 'dup_tool',
        servers: ['s1', 's2'],
        redundantTokens: estimateToolTokens(toolA),
      },
    ]);
    assert.equal(analysis.oversizedTools.length, 1);
    assert.equal(analysis.oversizedTools[0].server, 's2');
    assert.equal(analysis.oversizedTools[0].name, 'dup_tool');
  });

  it('renders aligned table and warnings', () => {
    const analysis = analyzeResults(
      [
        {
          name: 'github',
          status: 'ok',
          tools: [{ name: 'create_or_update_file', description: 'x'.repeat(200) }],
        },
        { name: 'remote', status: 'skipped', reason: 'remote', message: 'Remote/HTTP server skipped' },
      ],
      { warnTool: 1000 },
    );

    const report = formatReport(analysis);
    assert.match(report, /Server\s+Tools\s+Est\. Tokens\s+Share\s+Heaviest Tool/);
    assert.match(report, /github\s+1\s+~\d+\s+100%\s+create_or_update_file \(~\d+\)/);
    assert.match(report, /Total\s+1\s+~\d+\s+100%/);
    assert.match(report, /Skipped "remote"/);
  });

  it('outputs valid JSON with --json and enforces --max-tokens exit code', async () => {
    const out = [];
    const err = [];
    const codeOk = await run(
      ['--config', configPath, '--json', '--warn-tool', '100', '--max-tokens', '100000'],
      {
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      },
    );
    assert.equal(codeOk, 0);
    assert.equal(err.length, 0);

    const parsed = JSON.parse(out.join('\n'));
    assert.equal(parsed.totalTools, 4);
    assert.equal(parsed.budgetExceeded, false);
    assert.equal(parsed.duplicates.length, 1);
    assert.equal(parsed.duplicates[0].name, 'search_docs');
    assert.equal(parsed.oversizedTools.length, 1);
    assert.equal(parsed.oversizedTools[0].name, 'huge_tool');
    assert.equal(parsed.skipped.length, 1);

    const outExceeded = [];
    const codeFail = await run(
      ['--config', configPath, '--json', '--max-tokens', '10'],
      {
        stdout: (s) => outExceeded.push(s),
        stderr: (s) => err.push(s),
      },
    );
    assert.equal(codeFail, 1);
    const parsedFail = JSON.parse(outExceeded.join('\n'));
    assert.equal(parsedFail.budgetExceeded, true);
  });

  it('generates heavy-server, duplicate-tool, and verbose-description recommendations', () => {
    const heavyTool = {
      name: 'bulk_query',
      description: 'D'.repeat(400),
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    };
    const smallTool = {
      name: 'ping',
      description: 'ok',
      inputSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } },
    };
    const dupA = { name: 'search', description: 'Search A', inputSchema: { type: 'object' } };
    const dupB = { name: 'search', description: 'Search B longer', inputSchema: { type: 'object' } };

    const analysis = analyzeResults(
      [
        { name: 'heavy_srv', status: 'ok', tools: [heavyTool, dupA] },
        { name: 'light_srv', status: 'ok', tools: [smallTool, dupB] },
      ],
      { warnTool: 500 },
    );

    const recs = generateRecommendations(analysis);
    const heavyRec = recs.find((r) => r.type === 'heavy_server');
    assert.ok(heavyRec);
    assert.equal(heavyRec.server, 'heavy_srv');
    assert.equal(heavyRec.tokensSaved, analysis.servers[0].tokens);
    assert.match(heavyRec.message, /Disabling 'heavy_srv' saves ~/);

    const dupRec = recs.find((r) => r.type === 'duplicate_tool');
    assert.ok(dupRec);
    assert.equal(dupRec.tool, 'search');
    assert.deepEqual(dupRec.servers, ['heavy_srv', 'light_srv']);
    assert.equal(dupRec.tokensSaved, estimateToolTokens(dupA));

    const verboseRec = recs.find((r) => r.type === 'verbose_descriptions');
    assert.ok(verboseRec);
    assert.ok(verboseRec.tools.some((t) => t.server === 'heavy_srv' && t.name === 'bulk_query'));
  });

  it('computes --pct context window share in terminal and JSON output and respects --no-tips', async () => {
    const jsonOut = [];
    const code = await run(
      ['--config', configPath, '--pct', '10000', '--json'],
      { stdout: (s) => jsonOut.push(s), stderr: () => {} },
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(jsonOut.join('\n'));
    assert.equal(parsed.contextWindow, 10000);
    assert.equal(
      parsed.contextWindowPct,
      Number(((parsed.totalTokens / 10000) * 100).toFixed(1)),
    );
    assert.ok(Array.isArray(parsed.recommendations));
    assert.ok(parsed.recommendations.length > 0);

    // Bare --pct defaults to 200000 and terminal output includes Ways to Save unless --no-tips is set.
    const termOut = [];
    await run(['--config', configPath, '--pct'], {
      stdout: (s) => termOut.push(s),
      stderr: () => {},
    });
    const text = termOut.join('\n');
    assert.match(text, /Context impact: ~\d+ tokens \(~[\d.]+% of a 200k window before your first prompt\)/);
    assert.match(text, /Ways to Save:/);

    const noTipsOut = [];
    await run(['--config', configPath, '--no-tips'], {
      stdout: (s) => noTipsOut.push(s),
      stderr: () => {},
    });
    assert.doesNotMatch(noTipsOut.join('\n'), /Ways to Save:/);
  });
});
