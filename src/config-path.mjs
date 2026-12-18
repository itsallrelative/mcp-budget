import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Returns the platform-specific Claude Desktop config path.
 * @param {NodeJS.Platform} [platform]
 * @param {string} [homeDir]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function getClaudeDesktopConfigPath(
  platform = process.platform,
  homeDir = os.homedir(),
  env = process.env,
) {
  if (platform === 'darwin') {
    return path.join(
      homeDir,
      'Library',
      'Application Support',
      'Claude',
      'claude_desktop_config.json',
    );
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(configHome, 'Claude', 'claude_desktop_config.json');
}

/**
 * Returns candidate MCP config paths in priority order.
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.homeDir]
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {string[]}
 */
export function getCandidateConfigPaths({
  cwd = process.cwd(),
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  return [
    path.join(cwd, '.mcp.json'),
    path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
    path.join(homeDir, '.cursor', 'mcp.json'),
    getClaudeDesktopConfigPath(platform, homeDir, env),
  ];
}

/**
 * Resolves the MCP config path from an explicit flag or auto-detection.
 * @param {object} [options]
 * @param {string} [options.configPath]
 * @param {string} [options.cwd]
 * @param {string} [options.homeDir]
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {{ path: string, source: 'explicit' | 'auto' }}
 */
export function resolveConfigPath({
  configPath,
  cwd = process.cwd(),
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  if (configPath) {
    const resolved = path.resolve(cwd, configPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Config file not found: ${resolved}`);
    }
    return { path: resolved, source: 'explicit' };
  }

  const candidates = getCandidateConfigPaths({ cwd, homeDir, platform, env });
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { path: candidate, source: 'auto' };
    }
  }

  const searched = candidates.map((p) => `  - ${p}`).join('\n');
  throw new Error(
    `No MCP config file found. Searched:\n${searched}\n\nPass --config <path> to specify one.`,
  );
}

/**
 * Reads and normalizes server definitions from an MCP config file.
 * @param {string} filePath
 * @returns {Array<{
 *   name: string,
 *   command?: string,
 *   args: string[],
 *   env?: Record<string, string>,
 *   url?: string,
 *   disabled: boolean,
 * }>}
 */
export function loadMcpServers(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read config file ${filePath}: ${err.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }

  const rawServers = parsed?.mcpServers ?? parsed?.servers;
  if (!rawServers || typeof rawServers !== 'object' || Array.isArray(rawServers)) {
    return [];
  }

  return Object.entries(rawServers).map(([name, cfg]) => {
    const entry = cfg && typeof cfg === 'object' ? cfg : {};
    const url = entry.url ?? entry.serverUrl ?? entry.httpUrl;
    return {
      name,
      command: typeof entry.command === 'string' ? entry.command : undefined,
      args: Array.isArray(entry.args) ? entry.args.map(String) : [],
      env:
        entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)
          ? entry.env
          : undefined,
      url: typeof url === 'string' ? url : undefined,
      disabled: entry.disabled === true,
    };
  });
}
