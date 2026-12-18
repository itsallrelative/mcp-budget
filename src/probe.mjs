import { spawn } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_STDERR_BYTES = 4096;
const MAX_TOOL_PAGES = 20;

/**
 * Kills a child process cleanly, escalating to SIGKILL if needed.
 * @param {import('node:child_process').ChildProcess} child
 */
function killChild(child) {
  if (!child || child.killed || child.exitCode !== null) {
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const forceTimer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    }
  }, 250);
  forceTimer.unref();
}

/**
 * Probes a single stdio MCP server using newline-delimited JSON-RPC 2.0.
 * @param {{
 *   name: string,
 *   command?: string,
 *   args?: string[],
 *   env?: Record<string, string>,
 *   url?: string,
 *   disabled?: boolean,
 * }} server
 * @param {object} [options]
 * @param {number} [options.timeout]
 * @param {string} [options.version]
 * @returns {Promise<{
 *   name: string,
 *   status: 'ok' | 'skipped' | 'error',
 *   tools: Array<object>,
 *   reason?: string,
 *   message?: string,
 *   stderr?: string,
 * }>}
 */
export async function probeServer(
  server,
  { timeout = DEFAULT_TIMEOUT_MS, version = '0.1.0' } = {},
) {
  if (server.disabled) {
    return {
      name: server.name,
      status: 'skipped',
      reason: 'disabled',
      message: 'Server is marked disabled in config',
      tools: [],
    };
  }

  if (!server.command) {
    const reason = server.url ? 'remote' : 'no_command';
    const message = server.url
      ? `Remote/HTTP server (${server.url}) skipped`
      : 'No stdio command configured';
    return {
      name: server.name,
      status: 'skipped',
      reason,
      message,
      tools: [],
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    let stderr = '';
    let nextId = 1;
    let phase = 'initialize';
    let pageCount = 0;
    const tools = [];

    let child;
    try {
      child = spawn(server.command, server.args ?? [], {
        env: server.env ? { ...process.env, ...server.env } : process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        name: server.name,
        status: 'error',
        reason: 'spawn_error',
        message: err.message,
        tools: [],
      });
      return;
    }

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChild(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        name: server.name,
        status: 'error',
        reason: 'timeout',
        message: `Timed out after ${timeout}ms`,
        stderr: stderr.trim() || undefined,
        tools: [],
      });
    }, timeout);
    timer.unref();

    const send = (payload) => {
      if (settled || !child.stdin.writable) return;
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    };

    const sendToolsList = (cursor) => {
      const id = nextId++;
      phase = 'tools/list';
      send({
        jsonrpc: '2.0',
        id,
        method: 'tools/list',
        params: cursor ? { cursor } : {},
      });
      return id;
    };

    let expectedId = nextId++;

    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_STDERR_BYTES) {
        stderr += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES - stderr.length);
      }
    });

    child.on('error', (err) => {
      finish({
        name: server.name,
        status: 'error',
        reason: 'spawn_error',
        message: err.message,
        stderr: stderr.trim() || undefined,
        tools: [],
      });
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        finish({
          name: server.name,
          status: 'error',
          reason: 'exit',
          message: `Exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`,
          stderr: stderr.trim() || undefined,
          tools: [],
        });
      }
    });

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let newlineIdx;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          // Ignore non-JSON stdout noise (some servers log banners before RPC).
          continue;
        }

        if (msg.id !== expectedId) {
          continue;
        }

        if (msg.error) {
          finish({
            name: server.name,
            status: 'error',
            reason: 'protocol_error',
            message: msg.error.message || `JSON-RPC error ${msg.error.code}`,
            stderr: stderr.trim() || undefined,
            tools: [],
          });
          return;
        }

        if (phase === 'initialize') {
          send({
            jsonrpc: '2.0',
            method: 'notifications/initialized',
          });
          expectedId = sendToolsList();
        } else if (phase === 'tools/list') {
          const batch = Array.isArray(msg.result?.tools) ? msg.result.tools : [];
          tools.push(...batch);
          pageCount += 1;

          if (msg.result?.nextCursor && pageCount < MAX_TOOL_PAGES) {
            expectedId = sendToolsList(msg.result.nextCursor);
          } else {
            finish({
              name: server.name,
              status: 'ok',
              tools,
            });
            return;
          }
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: expectedId,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'mcp-budget',
          version,
        },
      },
    });
  });
}

/**
 * Probes all configured MCP servers concurrently.
 * @param {Array<object>} servers
 * @param {object} [options]
 * @param {number} [options.timeout]
 * @param {string} [options.version]
 * @returns {Promise<Array<object>>}
 */
export async function probeAllServers(servers, options = {}) {
  return Promise.all(servers.map((server) => probeServer(server, options)));
}
