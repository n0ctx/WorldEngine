import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertWorld, insertSession, insertMessage } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('character-beliefs');
sandbox.setEnv();
after(() => sandbox.cleanup());
const { applyStateMemoryOps } = await freshImport('backend/memory/state-memory-apply.js');
const { upsertEntity, upsertPresence, getEntityDetails, rollbackStateMemory } = await freshImport('backend/db/queries/state-memory.js');
const { renderStoryState } = await freshImport('backend/memory/state-memory-render.js');
const { db } = sandbox;
function scene() {
  const worldId = insertWorld(db).id;
  const sessionId = insertSession(db, { mode: 'writing', world_id: worldId }).id;
  for (const [entityId, seq, name] of [['a', 1, '林晚'], ['b', 2, '闻舟']]) {
    upsertEntity(sessionId, { entityId, seq, type: 'character', name }, 1);
  }
  upsertPresence(sessionId, 1, ['a', 'b']);
  function write(round, text, value, entity = 'e1') {
    const msg = insertMessage(db, sessionId, { role: 'assistant', content: text });
    return applyStateMemoryOps({ sessionId, worldId, round, evidenceMessageIds: [msg.id], turnText: text,
      ops: [{ op: 'belief', entity, topic: '来信人', value }],
    });
  }
  return { sessionId, worldId, write, read: () => getEntityDetails(sessionId, ['a', 'b']) };
}

test('同场两人的认知分别保留；真相揭露只更新知情方，回退恢复原误解', () => {
  const { sessionId, worldId, write, read } = scene();
  const mistaken = '林晚误以为信是母亲写的';
  const known = '闻舟知道信是父亲写的';
  assert.equal(write(1, `${mistaken}。${known}。`, mistaken).applied, 1);
  assert.equal(write(1, `${mistaken}。${known}。`, known, 'e2').applied, 1);
  const corrected = '林晚得知信出自父亲之手';
  assert.equal(write(2, corrected, corrected).applied, 1);
  assert.equal(read().a.dynamic['认知·来信人'], corrected);
  assert.equal(read().b.dynamic['认知·来信人'], known);
  rollbackStateMemory(sessionId, 1);
  const text = renderStoryState(sessionId, { worldId, userMessage: '林晚和闻舟聊起信。' });
  assert.match(text, /【林晚】[^【]*林晚误以为/);
  assert.match(text, /【闻舟】[^【]*闻舟知道/);
  assert.doesNotMatch(text, /得知/);
});

test('认知独立装箱，不能挤掉现状；追问具体认知时优先取对应原句', async () => {
  const { sessionId, worldId } = scene();
  const { upsertDynamicState } = await freshImport('backend/db/queries/state-memory.js');
  upsertDynamicState(sessionId, 'a', '位置', '码头', 1);
  for (let i = 0; i < 40; i++) {
    const topic = i === 39 ? '密信' : '来信人' + i;
    upsertDynamicState(sessionId, 'a', '认知·' + topic, '林晚误以为' + topic + '是某个遥远亲戚留下的', 2);
  }
  const render = userMessage => renderStoryState(sessionId, { worldId, userMessage, budget: 500 });
  assert.match(render('林晚的位置'), /码头/);
  assert.match(render('林晚知道密信吗？'), /误以为密信/);
  rollbackStateMemory(sessionId, 1);
  assert.doesNotMatch(render('林晚知道密信吗？'), /误以为/);
});

test('只接受本轮可见正文中明确归属该人物的原句，不采纳同场推断、旧句或虚构', () => {
  const { write, read } = scene();
  const line = '闻舟知道信是父亲写的';
  assert.equal(write(1, line, line).applied, 0);
  assert.equal(write(2, '林晚整夜没有说话。', '林晚知道信是父亲写的').applied, 0);
  assert.equal(write(3, '林晚没有听见。', '林晚没有听见').applied, 0);
  for (const text of ['闻舟误以为林晚知道暗号。', '林晚知道暗号吗？', '林晚知道暗号是假的。', '「林晚知道暗号。」']) {
    assert.equal(write(4, text, '林晚知道暗号').applied, 0, text);
  }
  assert.equal(read().a?.dynamic?.['认知·来信人'], undefined);
});
