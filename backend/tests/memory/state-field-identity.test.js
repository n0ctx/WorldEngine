import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { initSchema } from '../../db/schema.js';
import { createTestSandbox } from '../helpers/test-env.js';
import { insertCharacter, insertSession, insertWorld, insertTurnRecord } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('state-field-identity');
sandbox.setEnv();
const { db } = sandbox;
const { captureFullSnapshot, restoreStateFromSnapshot } = await import('../../memory/state-rollback.js');
const { saveVersion, restoreVersion } = await import('../../db/queries/story-versions.js');
const { upsertEntity } = await import('../../db/queries/state-memory.js');
const { writeStatePatch } = await import('../../memory/state-update-write.js');
const { loadStateUpdateTargets } = await import('../../memory/state-update-context.js');
const { upsertEntityStateValues } = await import('../../db/queries/session-entity-state-values.js');
after(() => sandbox.cleanup());

const scopes = await Promise.all(['world', 'persona', 'character'].map(async scope => ({
  scope,
  fields: await import(`../../services/${scope}-state-fields.js`),
  values: await import(`../../db/queries/session-${scope}-state-values.js`),
})));
for (const { scope, fields, values } of scopes) {
  const name = scope[0].toUpperCase() + scope.slice(1);
  const create = fields[`create${name}StateField`];
  const update = fields[`update${name}StateField`];
  const remove = fields[`delete${name}StateField`];
  const set = values[`upsertSession${name}StateValue`];

  test(`${scope}: 改名保留值，删除重建后会话、轮次、基线和故事版本均不串值`, () => {
    const world = insertWorld(db).id;
    const character = insertCharacter(db, world).id;
    const session = insertSession(db, { character_id: character }).id;
    const owner = scope === 'character' ? character : world;
    const define = field_key => create(world, { field_key, label: '测试', type: 'number', default_value: '1' });
    const old = define('old');
    define('keep');
    set(session, owner, 'old', '7');
    set(session, owner, 'keep', '8');
    const read = () => db.prepare(`SELECT field_key, runtime_value_json FROM session_${scope}_state_values WHERE session_id = ? ORDER BY field_key`).raw().all(session);
    const snapshot = captureFullSnapshot(session, world, [character]);
    const rollback = data => restoreStateFromSnapshot(session, world, [character], data);
    const json = JSON.stringify(snapshot);
    db.prepare('UPDATE sessions SET state_baseline_json = ? WHERE id = ?').run(json, session);
    insertTurnRecord(db, session, { state_snapshot: json });
    const version = saveVersion(session, '改名前');
    update(old.id, { field_key: 'new' });
    const renamed = [['keep', '8'], ['new', '7']];
    assert.deepEqual(read(), renamed);
    rollback(snapshot);
    assert.deepEqual(read(), renamed);
    remove(old.id);
    define('new');
    define('old');
    assert.deepEqual(read(), [['keep', '8']]);
    set(session, owner, 'old', '99');
    restoreVersion(session, version);
    assert.deepEqual(read(), [['keep', '8']]);
    for (const data of [db.prepare('SELECT state_baseline_json FROM sessions WHERE id = ?').pluck().get(session),
      db.prepare('SELECT state_snapshot FROM turn_records WHERE session_id = ?').pluck().get(session)]) {
      rollback(JSON.parse(data));
      assert.deepEqual(read(), [['keep', '8']]);
    }
  });
}

test('旧库按升级时的定义绑定旧快照，保留原文；删除后不能借同名字段复活 NPC 值', async () => {
  const world = insertWorld(db).id;
  const session = insertSession(db, { world_id: world, mode: 'writing' }).id;
  const { createCharacterStateField: create, deleteCharacterStateField: remove } = await import('../../services/character-state-fields.js');
  const define = () => create(world, { field_key: 'hp', label: '生命', type: 'number' });
  const old = define();
  upsertEntity(session, { entityId: 'npc', seq: 1, type: 'character', name: '小林' }, 1);
  upsertEntityStateValues(session, [{ entityId: 'npc', fieldKey: 'hp', runtimeValueJson: '77' }]);
  const version = saveVersion(session, '旧版');
  const data = JSON.parse(gunzipSync(db.prepare('SELECT snapshot FROM story_versions WHERE id = ?').pluck().get(version)));
  delete data.fieldIds;
  const legacy = gzipSync(JSON.stringify(data));
  db.prepare('UPDATE story_versions SET snapshot = ? WHERE id = ?').run(legacy, version);
  db.pragma('user_version = 8');
  initSchema(db);
  assert.deepEqual(db.prepare('SELECT snapshot FROM story_versions WHERE id = ?').pluck().get(version), legacy);
  const read = () => db.prepare('SELECT runtime_value_json FROM session_entity_state_values WHERE session_id = ?').pluck().all(session);
  const rollback = () => restoreStateFromSnapshot(session, world, [], { entityValues: { npc: { hp: '65' } } });
  rollback();
  assert.deepEqual(read(), ['65']);
  remove(old.id);
  define();
  assert.deepEqual(read(), []);
  restoreVersion(session, version);
  assert.deepEqual(read(), []);
  rollback();
  assert.deepEqual(read(), []);
});

test('模型等待期间重建、停用或改为手动的字段不再接收旧响应', async () => {
  const world = insertWorld(db);
  const character = insertCharacter(db, world.id);
  const session = insertSession(db, { character_id: character.id });
  upsertEntity(session.id, { entityId: 'npc', seq: 1, type: 'character', name: '小林' }, 1);
  const definitions = [];
  for (const { scope, fields } of scopes) {
    const name = scope[0].toUpperCase() + scope.slice(1);
    const create = field_key => fields[`create${name}StateField`](world.id, {
      field_key, type: 'number', label: field_key, update_mode: 'llm_auto',
    });
    create('keep');
    definitions.push({ fields, name, create, old: create('old'), disabled: create('disabled') });
  }
  const characterFields = definitions.find(row => row.name === 'Character');
  const local = characterFields.create('local');
  const targets = loadStateUpdateTargets(world.id, [character.id], world);
  characterFields.fields.updateCharacterStateField(local.id, { nearby_enabled: 0 });
  for (const { fields, name, create, old, disabled } of definitions) {
    fields[`delete${name}StateField`](old.id);
    create('old');
    fields[`update${name}StateField`](disabled.id, { update_mode: 'manual' });
  }
  const patch = { keep: 1, old: 2, disabled: 3 };
  await writeStatePatch({ world: patch, persona: patch, char_0: patch, entity_fields: { e1: { ...patch, local: 4 } } }, {
    targets, world, worldId: world.id, sessionId: session.id, sid: session.id,
    valueMaps: { charValueMaps: [{}] }, round: 1, turnText: '', realDate: false,
  });
  for (const scope of ['world', 'persona', 'character', 'entity']) {
    assert.deepEqual(db.prepare(`SELECT field_key FROM session_${scope}_state_values WHERE session_id = ?`).pluck().all(session.id), ['keep']);
  }
});
