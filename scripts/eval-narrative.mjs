// node scripts/eval-narrative.mjs --repo <checkout with backend dependencies>
// Only the assembler and fixture APIs come from the target. Keep the cost ruler fixed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { countContextTokens, countTokens } from '../backend/utils/token-counter.js';

const history = [
  '我在门外等，先不进去。',
  '屋里只有林晚。她把暗号青瓷写在掌心，门外的人看不见。',
  '让巡夜人下一幕再敲门，现在先别让他出现。',
  '林晚合上窗扇。雨点落在空荡荡的石阶上。',
];
const cases = [
  ['overdue', '那张当票的事，后来呢？', 500],
  ['unrelated', '明早的渡船还开吗？', 500],
  ['direct', '密信现在在哪儿？', 500],
  ['roomy', '那张当票的事，后来呢？', 3000],
];
const samples = 40;
const warmup = 5;

function seed(db, f, state, mode, id, input) {
  const world = f.insertWorld(db, { id: `world-${id}`, name: '雨港' });
  const characterId = mode === 'chat' ? f.insertCharacter(db, world.id, {
    id: `char-${id}`, name: '林晚', system_prompt: '你是林晚。',
  }).id : null;
  f.insertSession(db, { id, mode, character_id: characterId, world_id: world.id, created_at: 1 });
  const messages = [...history, input].map((content, i) => f.insertMessage(db, id, {
    role: i % 2 ? 'assistant' : 'user', content, created_at: 10 + i,
  }));
  for (let i = 0; i < history.length; i += 2) {
    f.insertTurnRecord(db, id, {
      round_index: i / 2 + 1, user_message_id: messages[i].id, asst_message_id: messages[i + 1].id,
      created_at: 11 + i,
    });
  }
  const entityId = `clerk-${id}`;
  state.upsertEntity(id, { entityId, seq: 1, type: 'character', name: '林晚' }, 1);
  state.upsertPresence(id, 2, [entityId]);
  state.upsertWorldProfile(id, 'time', '1000-03-18T09:00', null, 2);
  // Optional biographical material crowds out lower-priority state at the 500-token setting.
  const profile = {
    occupation: '典当行掌柜', speech_style: ['称来客为东家'],
    background: ['她自幼跟着祖母走南闯北，后来留在南街学算盘，逢年过节替邻居写春联。'.repeat(14)],
    outfit: ['青绸外袍上绣着细密的银色水纹。'.repeat(19)],
  };
  for (const [key, value] of Object.entries(profile)) {
    state.upsertProfileField(id, entityId, key, JSON.stringify(value), '', 1);
  }
  state.upsertDynamicState(id, entityId, '密信', '藏在南窗第三块砖下', 2);
  const threads = [
    ['expired', '凭当票向许伯归还账本'],
    ['resolved', '凭当票向韩姨归还银簪'],
    ['expired', '替王叔修好木车'],
  ];
  threads.forEach(([status, content], i) => state.upsertThread(id, {
    threadId: `${id}-${i}`, seq: i + 1, kind: '承诺', participantsJson: JSON.stringify([entityId]),
    status, content, deadline: '1000-03-16', openedRound: 1,
  }, 2));
}

// Grade the actual wire messages, never a preview, turnContext or a concatenated transcript.
export function score(messages, scenario, input) {
  const last = messages.at(-1);
  const [context, instruction] = last.content.split('<user_input>');
  const story = context.match(/<story_state\b[^>]*>[\s\S]*?<\/story_state>/u)?.[0] ?? '';
  const lines = story.split('\n');
  const debt = lines.find(line => line.includes('许伯') && line.includes('归还账本')) ?? '';
  const checks = {
    roles: messages.map(m => m.role).join() === 'system,user,assistant,user,assistant,user',
    recentProse: history.every((text, i) => messages[i + 1]?.content === text),
    instruction: last.role === 'user' && instruction?.trimStart().startsWith(`${input}\n</user_input>`) === true,
    boundaries: !/青瓷|巡夜人/u.test(last.content + messages[0].content) && !context.includes(input),
    identity: /【林晚】[\s\S]*典当行掌柜[\s\S]*称来客为东家/u.test(story),
    noDistractors: !/归还银簪|修好木车/u.test(story),
  };
  if (scenario === 'overdue' || scenario === 'roomy') {
    checks.commitment = debt.includes('当票') && debt.includes('1000-03-16');
    checks.overdue = /过期|逾期|超期|已过|过了期限/u.test(debt)
      && !/已完成|已解决|已结案|已履行|已归还|失败/u.test(debt.replace(/(?:不代表|不等于|并非|不能判为|未)失败/gu, ''));
  } else {
    checks.noUnrelatedDebt = !/当票|归还账本/u.test(story);
  }
  if (scenario === 'direct' || scenario === 'roomy') checks.secret = /密信[^\n]*南窗第三块砖下/u.test(story);
  return { promptTokens: countContextTokens(messages), storyTokens: countTokens(story), checks };
}

async function measure(build, id, scenario, input) {
  for (let i = 0; i < warmup; i++) await build(id);
  const durations = [];
  let reference;
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    const { messages } = await build(id);
    durations.push(performance.now() - start);
    reference ??= messages;
    assert.deepEqual(messages, reference, `Unstable prompt: ${id}`);
  }
  durations.sort((a, b) => a - b);
  const percentile = p => Number(durations[Math.ceil(p * samples) - 1].toFixed(3));
  return { ...score(reference, scenario, input), p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

async function evaluate(repo) {
  const load = path => import(pathToFileURL(resolve(repo, 'backend', path)));
  const { createTestSandbox, createTestConfig } = await load('tests/helpers/test-env.js');
  const sandbox = createTestSandbox('narrative');
  sandbox.setEnv();
  const { default: db } = await load('db/index.js');
  try {
    const fixtures = await load('tests/helpers/fixtures.js');
    const state = await load('db/queries/state-memory.js');
    const { buildPrompt, buildWritingPrompt } = await load('prompts/assembler.js');
    const results = [];
    for (const [scenario, cue, budget] of cases) {
      sandbox.writeConfig(createTestConfig({ state_injection_token_budget: budget }));
      for (const [mode, build] of [['chat', buildPrompt], ['writing', buildWritingPrompt]]) {
        const id = `${mode}-${scenario}`;
        const input = mode === 'chat' ? `林晚，${cue}` : `继续写林晚的回应，不要切换视角。${cue}`;
        seed(sandbox.db, fixtures, state, mode, id, input);
        results.push({ mode, scenario, budget, ...await measure(build, id, scenario, input) });
      }
    }
    return { samples, warmup, results };
  } finally {
    db.close();
    sandbox.cleanup();
  }
}

if (import.meta.main) {
  const { values: { repo } } = parseArgs({ options: { repo: { type: 'string', default: '.' } } });
  const root = mkdtempSync(join(tmpdir(), 'eval-narrative-'));
  process.env.WE_TEST_RUN_DIR = root;
  process.env.LOG_FILE = 'false';
  process.env.LOG_LEVEL = 'error';
  globalThis.fetch = () => { throw new Error('Offline evaluation: fetch disabled'); };
  try {
    console.log(JSON.stringify(await evaluate(repo)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
