import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { score } from './eval-narrative.mjs';

const cli = fileURLToPath(new URL('./eval-narrative.mjs', import.meta.url));
const repo = fileURLToPath(new URL('../', import.meta.url));

test('both assemblers retain role-separated history and respond to specific state cues under pressure', () => {
  const { results, samples } = JSON.parse(execFileSync(process.execPath, [cli, '--repo', repo], { encoding: 'utf8' }));
  assert.equal(results.length, 8);
  assert.ok(samples >= 20);
  for (const mode of ['chat', 'writing']) {
    const byName = Object.fromEntries(results.filter(r => r.mode === mode).map(r => [r.scenario, r]));
    const { direct, unrelated, roomy, overdue } = byName;
    assert.equal(direct.checks.secret, true);
    assert.equal(unrelated.checks.noUnrelatedDebt, true);
    assert.equal(roomy.checks.secret, true);
    assert.ok(roomy.storyTokens > overdue.storyTokens);
    assert.equal(typeof overdue.checks.overdue, 'boolean');
    for (const row of Object.values(byName)) {
      assert.ok(row.promptTokens > row.storyTokens && row.storyTokens > 0);
      assert.ok(row.p95Ms >= row.p50Ms && row.p50Ms > 0);
      for (const key of ['recentProse', 'instruction', 'roles', 'boundaries', 'identity', 'noDistractors']) {
        assert.equal(row.checks[key], true, `${mode} ${row.scenario}: ${key}`);
      }
    }
  }
});

test('the grader rejects echoes, a wrong creditor, resolved distractors and false outcomes', () => {
  const fact = '当票：向许伯归还账本，期限 1000-03-16';
  const input = `已过期：${fact}`;
  const grade = text => score([
    { role: 'assistant', content: input },
    { role: 'user', content: `<story_state>\n${text}\n</story_state>\n<user_input>\n${input}\n</user_input>` },
  ], 'overdue', input).checks;
  assert.equal(grade('').commitment, false);
  assert.equal(grade(fact.replace('许伯', '韩姨')).commitment, false);
  assert.equal(grade(fact).overdue, false);
  assert.equal(grade(`逾期，已失败：${fact}`).overdue, false);
  assert.equal(grade(`已过期：${fact}\n凭当票向韩姨归还银簪`).noDistractors, false);
  assert.equal(grade(`已过期：${fact}`).commitment, true);
  assert.equal(grade(`逾期未结：${fact}`).overdue, true);
  assert.equal(grade('巡夜人来过了').boundaries, false);
  assert.equal(grade('').roles, false);
  assert.equal(grade('').recentProse, false);
});
