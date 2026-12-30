import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildChildProcessEnv } from './helpers/test-env.js';

const serverUrl = pathToFileURL(fileURLToPath(new URL('../server.js', import.meta.url))).href;

async function occupyPort() {
  const holder = net.createServer().listen(0, '127.0.0.1');
  await once(holder, 'listening');
  return { holder, port: holder.address().port };
}

function spawnServer(options, signal) {
  const child = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    `const { startServer } = await import(${JSON.stringify(serverUrl)}); startServer(${JSON.stringify(options)});`,
  ], { env: buildChildProcessEnv({ LOG_FILE: 'false' }), stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { child, output: '' };
  const collect = (chunk) => { result.output += chunk; };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  result.waitFor = async (text) => {
    while (!result.output.includes(text)) {
      signal.throwIfAborted();
      assert.ok(child.exitCode === null && child.signalCode === null, result.output);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return result;
}

test('端口被短暂占用时，后端等它释放后正常启动', { timeout: 30_000 }, async (t) => {
  const { holder, port } = await occupyPort();
  const server = spawnServer({ host: '127.0.0.1', port, portWaitMs: 20_000 }, t.signal);
  t.after(() => { server.child.kill(); holder.close(); });

  await server.waitFor('等待释放');
  holder.close();
  await server.waitFor(`SERVER_READY:${port}`);

  const res = await fetch(`http://127.0.0.1:${port}/api/worlds`);
  assert.equal(res.status, 200);
});

test('端口一直被占用时，后端说明原因并以失败退出', { timeout: 30_000 }, async (t) => {
  const { holder, port } = await occupyPort();
  const server = spawnServer({ host: '127.0.0.1', port, portWaitMs: 0 }, t.signal);
  t.after(() => { server.child.kill(); holder.close(); });

  const [code] = await once(server.child, 'close');
  assert.equal(code, 1);
  assert.match(server.output, new RegExp(`端口 ${port} 仍被其他进程占用`));
  assert.doesNotMatch(server.output, /TypeError|SERVER_READY/);
});
