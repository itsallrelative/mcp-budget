const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

/**
 * Formats an integer with thousands separators.
 * @param {number} n
 * @returns {string}
 */
function fmtNum(n) {
  return NUMBER_FORMAT.format(n);
}

/**
 * Formats an approximate token count like `~8,420`.
 * @param {number} tokens
 * @returns {string}
 */
function fmtTokens(tokens) {
  return `~${fmtNum(tokens)}`;
}

/**
 * Formats a context window size concisely (e.g. 200000 -> "200k").
 * @param {number} tokens
 * @returns {string}
 */
function fmtWindow(tokens) {
  if (tokens >= 1000 && tokens % 1000 === 0) {
    return `${fmtNum(tokens / 1000)}k`;
  }
  return fmtNum(tokens);
}

/**
 * Formats the analysis report as an aligned terminal summary table.
 * @param {ReturnType<import('./analyze.mjs').analyzeResults>} analysis
 * @param {object} [options]
 * @param {number} [options.top]
 * @param {number} [options.maxTokens]
 * @param {number} [options.contextWindow]
 * @param {Array<{ message: string }>} [options.recommendations]
 * @param {boolean} [options.noTips]
 * @returns {string}
 */
export function formatReport(
  analysis,
  {
    top = 0,
    maxTokens,
    contextWindow = 200000,
    recommendations = [],
    noTips = false,
  } = {},
) {
  const lines = [];

  if (analysis.servers.length === 0) {
    lines.push('No active stdio MCP servers produced tool schemas.');
  } else {
    const rows = analysis.servers.map((s) => ({
      server: s.name,
      tools: fmtNum(s.toolCount),
      tokens: fmtTokens(s.tokens),
      share: `${s.share}%`,
      heaviest: s.heaviestTool
        ? `${s.heaviestTool.name} (${fmtTokens(s.heaviestTool.tokens)})`
        : '-',
    }));

    const totalRow = {
      server: 'Total',
      tools: fmtNum(analysis.totalTools),
      tokens: fmtTokens(analysis.totalTokens),
      share: analysis.totalTokens > 0 ? '100%' : '0%',
      heaviest: '',
    };

    const headers = {
      server: 'Server',
      tools: 'Tools',
      tokens: 'Est. Tokens',
      share: 'Share',
      heaviest: 'Heaviest Tool',
    };

    const wServer = Math.max(
      headers.server.length,
      totalRow.server.length,
      ...rows.map((r) => r.server.length),
    );
    const wTools = Math.max(
      headers.tools.length,
      totalRow.tools.length,
      ...rows.map((r) => r.tools.length),
    );
    const wTokens = Math.max(
      headers.tokens.length,
      totalRow.tokens.length,
      ...rows.map((r) => r.tokens.length),
    );
    const wShare = Math.max(
      headers.share.length,
      totalRow.share.length,
      ...rows.map((r) => r.share.length),
    );
    const wHeaviest = Math.max(
      headers.heaviest.length,
      ...rows.map((r) => r.heaviest.length),
    );

    const gap = '   ';
    const formatRow = (r, includeHeaviest = true) => {
      const base = [
        r.server.padEnd(wServer),
        r.tools.padStart(wTools),
        r.tokens.padStart(wTokens),
        r.share.padStart(wShare),
      ].join(gap);
      return includeHeaviest && r.heaviest ? `${base}${gap}${r.heaviest}` : base;
    };

    const headerLine = [
      headers.server.padEnd(wServer),
      headers.tools.padStart(wTools),
      headers.tokens.padStart(wTokens),
      headers.share.padStart(wShare),
      headers.heaviest,
    ].join(gap);

    const dividerLen =
      wServer + wTools + wTokens + wShare + wHeaviest + gap.length * 4;

    lines.push(headerLine);
    for (const row of rows) {
      lines.push(formatRow(row, true));
    }
    lines.push('-'.repeat(dividerLen));
    lines.push(formatRow(totalRow, false));

    if (contextWindow > 0) {
      const pct = ((analysis.totalTokens / contextWindow) * 100).toFixed(1);
      lines.push(
        `Context impact: ${fmtTokens(analysis.totalTokens)} tokens (~${pct}% of a ${fmtWindow(contextWindow)} window before your first prompt)`,
      );
    }
  }

  if (top > 0 && analysis.topTools.length > 0) {
    const slice = analysis.topTools.slice(0, top);
    lines.push('');
    lines.push(`Top ${slice.length} Heaviest Tools:`);
    for (const tool of slice) {
      lines.push(
        `  ${tool.server}/${tool.name} (${fmtTokens(tool.tokens)} tokens)`,
      );
    }
  }

  const warnings = [];
  for (const dup of analysis.duplicates) {
    warnings.push(
      `Duplicate tool "${dup.name}" found in: ${dup.servers.join(', ')}`,
    );
  }
  for (const tool of analysis.oversizedTools) {
    warnings.push(
      `Oversized tool "${tool.server}/${tool.name}" (${fmtTokens(tool.tokens)} tokens > ${fmtNum(analysis.warnToolThreshold)})`,
    );
  }
  for (const s of analysis.skipped) {
    warnings.push(`Skipped "${s.name}": ${s.message}`);
  }
  for (const e of analysis.errors) {
    warnings.push(`Error "${e.name}": ${e.message}`);
  }
  if (
    typeof maxTokens === 'number' &&
    analysis.totalTokens > maxTokens
  ) {
    warnings.push(
      `Budget exceeded: ${fmtTokens(analysis.totalTokens)} > ${fmtNum(maxTokens)} max tokens`,
    );
  }

  if (warnings.length > 0) {
    lines.push('');
    lines.push('Warnings:');
    for (const w of warnings) {
      lines.push(`  - ${w}`);
    }
  }

  if (!noTips && recommendations.length > 0) {
    lines.push('');
    lines.push('Ways to Save:');
    for (const rec of recommendations) {
      lines.push(`  - ${rec.message}`);
    }
  }

  return lines.join('\n');
}
