const DEFAULT_WARN_TOOL_TOKENS = 1000;
const HEAVY_SERVER_SHARE_PCT = 30;
const HEAVY_SERVER_TOKENS = 10000;
const VERBOSE_DESCRIPTION_SHARE = 0.4;

/**
 * Estimates context-window tokens for a tool schema using ~chars/4.
 * @param {object} tool
 * @returns {number}
 */
export function estimateToolTokens(tool) {
  return Math.ceil(JSON.stringify(tool).length / 4);
}

/**
 * Estimates tokens used by a tool's description field alone.
 * @param {object} tool
 * @returns {number}
 */
export function estimateDescriptionTokens(tool) {
  if (typeof tool?.description !== 'string' || tool.description.length === 0) {
    return 0;
  }
  return Math.ceil(tool.description.length / 4);
}

/**
 * Analyzes probed MCP server results for token usage, bloat, and collisions.
 * @param {Array<{
 *   name: string,
 *   status: 'ok' | 'skipped' | 'error',
 *   tools: Array<{ name?: string }>,
 *   reason?: string,
 *   message?: string,
 *   stderr?: string,
 * }>} probeResults
 * @param {object} [options]
 * @param {number} [options.warnTool]
 * @returns {{
 *   servers: Array<{
 *     name: string,
 *     toolCount: number,
 *     tokens: number,
 *     share: number,
 *     heaviestTool: { name: string, tokens: number } | null,
 *     tools: Array<{ name: string, tokens: number }>,
 *   }>,
 *   skipped: Array<{ name: string, reason?: string, message?: string }>,
 *   errors: Array<{ name: string, reason?: string, message?: string, stderr?: string }>,
 *   totalTools: number,
 *   totalTokens: number,
 *   duplicates: Array<{ name: string, servers: string[] }>,
 *   oversizedTools: Array<{ server: string, name: string, tokens: number }>,
 *   topTools: Array<{ server: string, name: string, tokens: number }>,
 *   warnToolThreshold: number,
 * }}
 */
export function analyzeResults(
  probeResults,
  { warnTool = DEFAULT_WARN_TOOL_TOKENS } = {},
) {
  const activeServers = [];
  const skipped = [];
  const errors = [];
  const toolToServers = new Map();
  const allTools = [];
  const oversizedTools = [];

  for (const result of probeResults) {
    if (result.status === 'skipped') {
      skipped.push({
        name: result.name,
        reason: result.reason,
        message: result.message,
      });
      continue;
    }

    if (result.status === 'error') {
      errors.push({
        name: result.name,
        reason: result.reason,
        message: result.message,
        stderr: result.stderr,
      });
      continue;
    }

    const analyzedTools = (result.tools ?? []).map((tool) => {
      const toolName = String(tool?.name ?? '(unnamed)');
      const tokens = estimateToolTokens(tool);
      const descriptionTokens = estimateDescriptionTokens(tool);
      const descriptionShare = tokens > 0 ? descriptionTokens / tokens : 0;

      if (!toolToServers.has(toolName)) {
        toolToServers.set(toolName, []);
      }
      toolToServers.get(toolName).push({ server: result.name, tokens });

      const toolEntry = {
        server: result.name,
        name: toolName,
        tokens,
        descriptionTokens,
        descriptionShare,
      };

      allTools.push(toolEntry);
      if (tokens > warnTool) {
        oversizedTools.push({ server: result.name, name: toolName, tokens });
      }

      return {
        name: toolName,
        tokens,
        descriptionTokens,
        descriptionShare,
      };
    });

    analyzedTools.sort((a, b) => b.tokens - a.tokens);
    const serverTokens = analyzedTools.reduce((sum, t) => sum + t.tokens, 0);

    activeServers.push({
      name: result.name,
      toolCount: analyzedTools.length,
      tokens: serverTokens,
      share: 0,
      heaviestTool: analyzedTools[0] ?? null,
      tools: analyzedTools,
    });
  }

  activeServers.sort((a, b) => b.tokens - a.tokens);

  const totalTools = activeServers.reduce((sum, s) => sum + s.toolCount, 0);
  const totalTokens = activeServers.reduce((sum, s) => sum + s.tokens, 0);

  for (const server of activeServers) {
    server.share =
      totalTokens > 0 ? Math.round((server.tokens / totalTokens) * 100) : 0;
  }

  const duplicates = [];
  for (const [name, entries] of toolToServers.entries()) {
    const uniqueServers = [...new Set(entries.map((e) => e.server))];
    if (uniqueServers.length > 1) {
      const copyTokens = entries.map((e) => e.tokens);
      const totalCopyTokens = copyTokens.reduce((sum, t) => sum + t, 0);
      const maxCopyTokens = Math.max(...copyTokens);
      duplicates.push({
        name,
        servers: uniqueServers,
        redundantTokens: totalCopyTokens - maxCopyTokens,
      });
    }
  }
  duplicates.sort((a, b) => a.name.localeCompare(b.name));

  oversizedTools.sort((a, b) => b.tokens - a.tokens);
  allTools.sort((a, b) => b.tokens - a.tokens);

  return {
    servers: activeServers,
    skipped,
    errors,
    totalTools,
    totalTokens,
    duplicates,
    oversizedTools,
    topTools: allTools,
    warnToolThreshold: warnTool,
  };
}

const FMT_NUM = new Intl.NumberFormat('en-US');

/**
 * Generates prioritized, actionable token-saving recommendations.
 * @param {ReturnType<typeof analyzeResults>} analysis
 * @param {object} [options]
 * @param {number} [options.maxTokens]
 * @param {boolean} [options.suggestTrim]
 * @returns {Array<{
 *   type: 'heavy_server' | 'duplicate_tool' | 'oversized_tools' | 'verbose_descriptions' | 'trim_budget',
 *   priority: number,
 *   tokensSaved?: number,
 *   server?: string,
 *   tool?: string,
 *   servers?: string[],
 *   tools?: Array<{ server: string, name: string, tokens: number, descriptionTokens: number, descriptionPct: number }>,
 *   message: string,
 * }>}
 */
export function generateRecommendations(
  analysis,
  { maxTokens, suggestTrim = false } = {},
) {
  const recs = [];

  // 1. Heavy Server Warning (>= 30% share or > 10,000 tokens)
  for (const server of analysis.servers) {
    if (
      server.share >= HEAVY_SERVER_SHARE_PCT ||
      server.tokens > HEAVY_SERVER_TOKENS
    ) {
      recs.push({
        type: 'heavy_server',
        priority: 1,
        server: server.name,
        tokensSaved: server.tokens,
        message: `Disabling '${server.name}' saves ~${FMT_NUM.format(server.tokens)} tokens (${server.share}% of total) — move it to a separate profile when not needed.`,
      });
    }
  }

  // 2. Duplicate / Overlapping Tools
  for (const dup of analysis.duplicates) {
    const saved = dup.redundantTokens ?? 0;
    const savedText = saved > 0 ? ` (saves ~${FMT_NUM.format(saved)} redundant tokens)` : '';
    recs.push({
      type: 'duplicate_tool',
      priority: 2,
      tool: dup.name,
      servers: dup.servers,
      tokensSaved: saved,
      message: `Duplicate tool '${dup.name}' in ${dup.servers.join(', ')} — disable one copy or keep only the preferred server${savedText}.`,
    });
  }

  // 3. Oversized Tool Schemas grouped by server
  const oversizedByServer = new Map();
  for (const tool of analysis.oversizedTools) {
    if (!oversizedByServer.has(tool.server)) {
      oversizedByServer.set(tool.server, []);
    }
    oversizedByServer.get(tool.server).push(tool);
  }

  for (const [serverName, tools] of oversizedByServer.entries()) {
    const sumTokens = tools.reduce((sum, t) => sum + t.tokens, 0);
    const thresholdText = FMT_NUM.format(analysis.warnToolThreshold);
    if (tools.length > 1) {
      recs.push({
        type: 'oversized_tools',
        priority: 3,
        server: serverName,
        tokensSaved: sumTokens,
        message: `'${serverName}' has ${tools.length} tools over ${thresholdText} tokens totaling ~${FMT_NUM.format(sumTokens)} tokens — consider a narrower toolset, wrapper server, or lazy-loading proxy.`,
      });
    } else {
      const single = tools[0];
      recs.push({
        type: 'oversized_tools',
        priority: 3,
        server: serverName,
        tool: single.name,
        tokensSaved: single.tokens,
        message: `'${serverName}/${single.name}' is ~${FMT_NUM.format(single.tokens)} tokens (>${thresholdText}) — consider a narrower toolset or wrapper server.`,
      });
    }
  }

  // 4. Verbose Descriptions (> 40% of a tool's schema tokens)
  const verboseTools = analysis.topTools
    .filter((t) => t.descriptionShare > VERBOSE_DESCRIPTION_SHARE)
    .map((t) => ({
      server: t.server,
      name: t.name,
      tokens: t.tokens,
      descriptionTokens: t.descriptionTokens,
      descriptionPct: Math.round(t.descriptionShare * 100),
    }));

  if (verboseTools.length > 0) {
    const totalDescTokens = verboseTools.reduce(
      (sum, t) => sum + t.descriptionTokens,
      0,
    );
    const preview = verboseTools
      .slice(0, 3)
      .map((t) => `${t.server}/${t.name} (${t.descriptionPct}%)`)
      .join(', ');
    const more =
      verboseTools.length > 3 ? ` (+${verboseTools.length - 3} more)` : '';
    recs.push({
      type: 'verbose_descriptions',
      priority: 4,
      tokensSaved: totalDescTokens,
      tools: verboseTools,
      message: `${verboseTools.length} tool${verboseTools.length === 1 ? '' : 's'} spend >40% of schema tokens on descriptions (e.g. ${preview}${more}) — trim boilerplate docs in custom servers you control.`,
    });
  }

  // 5. Quick Budget Trim summary (when --suggest-trim or --max-tokens is exceeded)
  if (
    analysis.servers.length > 0 &&
    (suggestTrim || (typeof maxTokens === 'number' && analysis.totalTokens > maxTokens))
  ) {
    const heaviest = analysis.servers[0];
    const remaining = analysis.totalTokens - heaviest.tokens;
    const budgetNote =
      typeof maxTokens === 'number'
        ? remaining <= maxTokens
          ? ` (brings total to ~${FMT_NUM.format(remaining)}, within your ${FMT_NUM.format(maxTokens)} budget)`
          : ` (remaining ~${FMT_NUM.format(remaining)} still exceeds ${FMT_NUM.format(maxTokens)})`
        : '';

    let fitNote = '';
    if (typeof maxTokens === 'number') {
      const kept = [];
      let running = 0;
      // Keep smallest servers first to maximize retained tools under budget.
      for (const s of [...analysis.servers].reverse()) {
        if (running + s.tokens <= maxTokens) {
          kept.push(s.name);
          running += s.tokens;
        }
      }
      if (kept.length > 0 && kept.length < analysis.servers.length) {
        fitNote = ` Keeping only [${kept.join(', ')}] stays under ${FMT_NUM.format(maxTokens)} (~${FMT_NUM.format(running)} tokens).`;
      }
    }

    recs.push({
      type: 'trim_budget',
      priority: 5,
      server: heaviest.name,
      tokensSaved: heaviest.tokens,
      message: `Quick trim: removing '${heaviest.name}' alone saves ~${FMT_NUM.format(heaviest.tokens)} tokens${budgetNote}.${fitNote}`,
    });
  }

  recs.sort((a, b) => a.priority - b.priority || (b.tokensSaved ?? 0) - (a.tokensSaved ?? 0));
  return recs;
}
