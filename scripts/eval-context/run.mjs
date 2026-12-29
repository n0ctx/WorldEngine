#!/usr/bin/env node
/**
 * run.mjs — 上下文压缩的确定性对照评测（不连真实模型）
 *
 * 用法：
 *   node scripts/eval-context/run.mjs --repo <WorldEngine 检出目录> --out <结果.json>
 *        [--rounds 150] [--budget 2000] [--ctx 32768] [--restart-at 75] [--rollback-to 100] [--seed 7]
 *        [--fail compress,middle] [--max-output 1024] [--assert-main-window 1] [--cadence rapid] [--local-recall 1]
 *
 * --fail 模拟指定调用失败。--cadence rapid 不在轮间特意等待维护任务。
 * --assert-main-window 1 要求所有剧情请求（含第 999 轮探针）成功调用主模型且输入与输出预留未超过窗口。
 *
 * 对给定检出目录启动一个独立的后端（临时数据目录，不碰真实数据），模型指向本目录的 fake-llm.mjs，
 * 用固定种子的虚构语料走完 --rounds 轮对话：中途在 --restart-at 轮后重启后端一次，结束后删掉第
 * --rollback-to+1 轮起的消息（回退），再发一轮，检查回退后的提示词里有没有被撤销剧情的事实。
 * 语料与摘要器都在本仓库（新版）里，新旧两版用同一份语料、同一个假模型和同一个 token 计数器。
 *
 * 结果是架构层面的度量：同一个确定性摘要器下各轮的主提示词规模、维护调用的次数与输入量、事实与未了承诺的保留率、
 * 回退后的污染、每轮耗时。不代表任何真实模型的摘要质量。
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { buildStoryCorpus } from '../../backend/tests/helpers/story-corpus.js';
import { startFakeLlm } from './fake-llm.mjs';

const CHECKPOINTS = [25, 50, 75, 100, 125, 150];
const ROLLBACK_PROBE = '（第999轮）林遥停下脚步，回头看了一眼。';

function parseArgs(argv) {
  const args = { rounds: 150, budget: 2000, ctx: 32768, restartAt: 75, rollbackTo: 100, seed: 7, maxOutput: 1024 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    args[key] = ['repo', 'out', 'fail', 'cadence'].includes(key) ? argv[i + 1] : Number(argv[i + 1]);
  }
  if (!args.repo || !args.out) throw new Error('需要 --repo 与 --out');
  return args;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startBackend(backend) {
  const { repo, dataDir, port, base } = backend;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(repo, 'backend'),
    // 不继承外部数据路径、模型配置、代理或 Node 启动参数。
    env: {
      SystemRoot: process.env.SystemRoot,
      HOME: dataDir, USERPROFILE: dataDir, TMPDIR: dataDir, TEMP: dataDir, TMP: dataDir,
      HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'production', WE_LLM_RETRY_MAX: '0',
      WE_DATA_DIR: dataDir,
      WE_DB_PATH: path.join(dataDir, 'worldengine.db'),
      WE_CONFIG_PATH: path.join(dataDir, 'config.json'),
      WE_UPLOADS_DIR: path.join(dataDir, 'uploads'),
      ASSISTANT_STATE_DIR: path.join(dataDir, 'assistant'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  backend.child = child;
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  await once(child, 'spawn');
  const deadline = performance.now() + 20000;
  while (performance.now() < deadline) {
    try {
      if ((await fetch(`${base}/api/worlds`, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch { /* 还没起来 */ }
    if (child.exitCode != null || child.signalCode != null) throw new Error(`后端启动失败：${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('后端启动超时');
}

async function stopBackend(backend) {
  const { child } = backend;
  if (!child?.pid || child.exitCode != null || child.signalCode != null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 3000);
  try { await exited; } finally { clearTimeout(force); }
}

async function api(base, method, url, body) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

/** 发一轮对话，分别测首个正文事件和 SSE 结束。压缩不随 SSE 关闭等待。 */
async function chat(base, sessionId, content) {
  const started = performance.now();
  const res = await fetch(`${base}/api/sessions/${sessionId}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw new Error(`chat → ${res.status} ${await res.text()}`);
  const events = [];
  let firstTextMs = null;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (const line of buffer.split('\n')) {
      if (line.startsWith('data: ')) {
        try {
          const event = JSON.parse(line.slice(6));
          if (firstTextMs === null && typeof event.delta === 'string' && event.delta.length > 0) firstTextMs = performance.now() - started;
          events.push(event);
        } catch { /* 非 JSON 行 */ }
      }
    }
    buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
  }
  return { ms: performance.now() - started, firstTextMs, failures: events.filter((event) => /failed|error/.test(event.type ?? '')) };
}

const factKey = (fact) => fact.text.replace(/^※/, '').replace(/。$/, '');

/** 第 k 轮主提示词里，k 之前的事实与当时仍未兑现的承诺各保住了多少 */
function retention(prompt, corpus, round) {
  const earlier = corpus.facts.filter((fact) => fact.round < round);
  const fulfilRound = new Map();
  for (const fact of corpus.facts.filter((item) => item.kind === 'fulfil')) {
    fulfilRound.set(fact.text.match(/对(.+?)的承诺/)[1] + fact.text.match(/已经(.+?)，/)[1], fact.round);
  }
  const openPromises = earlier.filter((fact) => fact.kind === 'promise' && !(fulfilRound.get(fact.who + fact.task) < round));
  const kept = (list) => prompt ? list.filter((fact) => prompt.includes(factKey(fact))).length : null;
  return {
    facts: earlier.length,
    factsKept: kept(earlier),
    openPromises: openPromises.length,
    openPromisesKept: kept(openPromises),
    earlyFacts: earlier.filter((fact) => fact.round <= round / 2).length,
    earlyFactsKept: kept(earlier.filter((fact) => fact.round <= round / 2)),
  };
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? null : Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]);
}

function writeConfig(dataDir, fakePort, args) {
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    llm: { provider: 'llamacpp', base_url: `http://127.0.0.1:${fakePort}`, model: 'fake-model', max_tokens: args.maxOutput },
    short_term_token_budget: args.budget,
    local_recall_enabled: args.localRecall === 1,
    memory_expansion_enabled: true,
    suggestion_enabled: false,
  }, null, 2));
}

/** 建世界、角色、会话，走完语料；在 restartAt 轮后重启一次后端。 */
async function playCorpus(backend, corpus, fake, args) {
  await startBackend(backend);
  const world = await api(backend.base, 'POST', '/api/worlds', { name: '雾川（评测）', profile_defaults: { time: '1000-03-07' } });
  const character = await api(backend.base, 'POST', `/api/worlds/${world.id}/characters`, { name: '旁白', system_prompt: '你是这个故事的叙述者。' });
  const session = await api(backend.base, 'POST', `/api/characters/${character.id}/sessions`, {});
  const turns = [];
  for (const entry of corpus.rounds) {
    const { ms, firstTextMs, failures } = await chat(backend.base, session.id, entry.user);
    if (args.cadence !== 'rapid' || entry.round === args.restartAt) await fake.idle();
    turns.push({ round: entry.round, ms, firstTextMs, failures: failures.length });
    if (entry.round === args.restartAt) {
      await stopBackend(backend);
      await startBackend(backend);
    }
  }
  await fake.idle();
  await rollbackAndProbe(backend, session, fake, args);
  return turns;
}

/** 删掉第 rollbackTo+1 轮起的消息（回退），再发一轮探针 */
async function rollbackAndProbe(backend, session, fake, args) {
  const messages = await api(backend.base, 'GET', `/api/sessions/${session.id}/messages`);
  const cut = messages.find((msg) => msg.role === 'user' && msg.content.includes(`（第${args.rollbackTo + 1}轮）`));
  if (!cut) throw new Error(`无法回退：找不到第 ${args.rollbackTo + 1} 轮用户消息`);
  await api(backend.base, 'DELETE', `/api/sessions/${session.id}/messages/${cut.id}`);
  await chat(backend.base, session.id, ROLLBACK_PROBE);
  await fake.idle();
}

/** 含回退探针和失败请求。仅估算假模型收发的内容，不含输出预留，不代表真实计费。 */
function providerUsage(calls) {
  const empty = () => ({ calls: 0, failed: 0, estimatedInputTokens: 0, estimatedOutputTokens: 0 });
  const total = empty();
  const byKind = {};
  for (const call of calls) {
    byKind[call.kind] ??= empty();
    for (const stats of [total, byKind[call.kind]]) {
      stats.calls += 1;
      stats.failed += Number(call.failed === true);
      stats.estimatedInputTokens += call.promptTokens;
      stats.estimatedOutputTokens += call.estimatedOutputTokens;
    }
  }
  return { ...total, byKind };
}

function auxStats({ main: _main, ...aux }) {
  return Object.fromEntries(Object.entries(aux).map(([kind, { calls, estimatedInputTokens, failed }]) => [
    kind, { calls, promptTokens: estimatedInputTokens, failed },
  ]));
}

function summarizeRun({ repo, args, corpus, calls, turns }) {
  const mainCalls = calls.filter((call) => call.kind === 'main');
  const mainByRound = new Map(mainCalls.filter((call) => call.round).map((call) => [call.round, call]));
  const probe = mainByRound.get(999);
  const probePrompt = probe?.prompt;
  const keptKeys = new Set(corpus.facts.filter((fact) => fact.round <= args.rollbackTo).map(factKey));
  const undone = corpus.facts.filter((fact) => fact.round > args.rollbackTo && !keptKeys.has(factKey(fact)));
  const usage = providerUsage(calls);
  const result = {
    repo,
    params: { rounds: args.rounds, budget: args.budget, contextLimit: args.ctx, restartAt: args.restartAt, rollbackTo: args.rollbackTo, seed: args.seed, fail: args.fail ?? null, localRecall: args.localRecall === 1 },
    checkpoints: CHECKPOINTS.filter((round) => round <= args.rounds).map((round) => ({
      round,
      promptTokens: mainByRound.get(round)?.promptTokens ?? null,
      ...retention(mainByRound.get(round)?.prompt, corpus, round),
    })),
    mainFailedRounds: mainCalls.filter((call) => call.failed).map((call) => call.round),
    mainTurnsReached: turns.filter(({ round }) => mainByRound.has(round)).length,
    maxPromptTokens: Math.max(0, ...mainCalls.map((call) => call.promptTokens)),
    inputTokens: {
      main: mainCalls.reduce((sum, call) => sum + call.promptTokens, 0),
      all: usage.estimatedInputTokens,
    },
    windowViolations: calls.filter((call) => call.promptTokens + call.outputAllowance > args.ctx)
      .map(({ kind, round, promptTokens, outputAllowance }) => ({ kind, round, promptTokens, outputAllowance })),
    providerUsage: usage,
    aux: auxStats(usage.byKind),
    rollback: {
      probeReachedMain: !!probe,
      undoneFacts: undone.length,
      leakedFacts: probePrompt ? undone.filter((fact) => probePrompt.includes(factKey(fact))).length : null,
      probePromptTokens: probe?.promptTokens ?? null,
      factsKeptAfterRollback: probePrompt ? retention(probePrompt, corpus, args.rollbackTo + 1) : null,
    },
    turnMs: {
      p50: percentile(turns.map((turn) => turn.ms), 0.5),
      p95: percentile(turns.map((turn) => turn.ms), 0.95),
      last20p50: percentile(turns.slice(-20).map((turn) => turn.ms), 0.5),
      firstTextP95: percentile(turns.map((turn) => turn.firstTextMs).filter((ms) => ms !== null), 0.95),
    },
    turnFailures: turns.reduce((sum, turn) => sum + turn.failures, 0),
    promptTokensByRound: mainCalls.filter((call) => call.round && call.round !== 999).map((call) => [call.round, call.promptTokens]),
  };
  const prompts = Object.fromEntries([...CHECKPOINTS, 999].map((round) => [round, mainByRound.get(round)?.prompt ?? null]));
  return { result, prompts };
}

function writeResult(out, { result, prompts }) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  const promptsPath = `${out.replace(/\.json$/, '')}.prompts.json`;
  fs.writeFileSync(promptsPath, JSON.stringify(prompts, null, 2));
  const { promptTokensByRound: _byRound, ...brief } = result;
  console.log(JSON.stringify(brief, null, 2));
}

function assertMainWindow({ result, prompts }) {
  if (result.mainFailedRounds.length) {
    throw new Error(`主模型调用失败，轮次：${result.mainFailedRounds.join(', ')}（999 为回退探针）`);
  }
  if (result.mainTurnsReached !== result.params.rounds) {
    throw new Error(`到达主模型的剧情轮次不足：${result.mainTurnsReached}/${result.params.rounds}`);
  }
  if (!prompts[999]) throw new Error('未收到回退探针的主模型提示词');
  if (result.windowViolations.some(({ kind }) => kind === 'main')) {
    throw new Error('主模型输入和输出预留超过了窗口');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repo = path.resolve(args.repo);
  const corpus = buildStoryCorpus({ rounds: args.rounds, seed: args.seed });
  const fake = await startFakeLlm({ corpus, contextLimit: args.ctx, failKinds: args.fail?.split(',') });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'we-eval-context-'));
  try {
    writeConfig(dataDir, fake.port, args);
    const port = await freePort();
    const backend = { repo, dataDir, port, base: `http://127.0.0.1:${port}` };
    let turns;
    try {
      turns = await playCorpus(backend, corpus, fake, args);
    } finally {
      await stopBackend(backend);
    }
    const report = summarizeRun({ repo, args, corpus, calls: fake.calls, turns });
    writeResult(args.out, report);
    if (args.assertMainWindow) assertMainWindow(report);
  } finally {
    await fake.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
