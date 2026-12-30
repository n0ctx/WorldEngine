import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertPersona, insertPersonaStateField, insertPersonaStateValue, insertSession, insertSessionPersonaStateValue, insertWorld } from '../helpers/fixtures.js';
import { initSchema } from '../../db/schema.js';

const sandbox = createTestSandbox('dice-service');
sandbox.setEnv();
const { db } = sandbox;
after(() => sandbox.cleanup());

const { MAX_FACES, normalizeDie } = await freshImport('backend/services/dice-rules.js');
const { createDie, listDice, reorderDice, updateDie, deleteDie } = await freshImport('backend/services/dice.js');
const { rollDie, rollTurnDice } = await freshImport('backend/services/dice-roll.js');
const { exportWorld, importWorld } = await freshImport('backend/services/import-export.js');
const { renderDiceSection } = await freshImport('backend/prompts/dice-section.js');

const BANDS = [{ min: 6, max: null, prompt: '成功' }, { min: 1, max: 5, prompt: '失败' }];
const fixed = (patch = {}) => ({ id: 'd', name: '检定', trigger_mode: 'manual', face_source: 'fixed', faces: 20, bands: [], ...patch });
const noState = () => [];

function boundWorld(defaultValue = '12') {
  const world = insertWorld(db);
  insertPersona(db, world.id, { name: '玩家' });
  const field = insertPersonaStateField(db, world.id, { field_key: 'str', label: '力量', type: 'number', default_value: defaultValue });
  const session = insertSession(db, { world_id: world.id, mode: 'writing' });
  const die = createDie(world.id, { name: '力量检定', face_source: 'persona_state', field_id: field.id, trigger_mode: 'auto', bands: BANDS });
  const roll = () => rollTurnDice({ sessionId: session.id, worldId: world.id, fresh: true }).record.results[0];
  return { world, field, session, die, roll };
}

test('配置校验：区间排序，允许空档，拒绝重叠、越界和空名称', () => {
  assert.deepEqual(normalizeDie({ name: ' 力 ', bands: BANDS }).bands.map((band) => band.min), [1, 6]);
  normalizeDie({ name: 'x', bands: [{ min: 1, max: 1 }, { min: 20, max: 20 }] });
  assert.throws(() => normalizeDie({ name: 'x', bands: [{ min: 1, max: 5 }, { min: 5, max: 8 }] }), /重叠/);
  assert.throws(() => normalizeDie({ name: 'x', bands: [{ min: 1, max: null }, { min: 5, max: 8 }] }), /重叠/);
  assert.throws(() => normalizeDie({ name: 'x', bands: [{ min: 5, max: 2 }] }), /终点/);
  assert.throws(() => normalizeDie({ name: 'x', bands: [{ min: 0, max: 2 }] }), /起点/);
  assert.throws(() => normalizeDie({ name: ' ' }), /名称/);
  for (const faces of [1, 2.5, MAX_FACES + 1, '20']) assert.throws(() => normalizeDie({ name: 'x', faces }), /面数/);
});

test('点数落在 1..面数 内，最小与最大面数都能掷', () => {
  for (const faces of [2, 20, MAX_FACES]) {
    for (let i = 0; i < 50; i++) {
      const { value } = rollDie(fixed({ faces }), noState);
      assert.ok(Number.isInteger(value) && value >= 1 && value <= faces);
    }
    const seen = [];
    rollDie(fixed({ faces }), noState, (min, max) => { seen.push(min, max); return min; });
    assert.deepEqual(seen, [1, faces + 1]);
  }
});

test('命中区间的边界、开放上限与空档', () => {
  const at = (value, bands) => rollDie(fixed({ bands }), noState, () => value);
  const bands = [{ min: 1, max: 1, prompt: '大失败' }, { min: 15, max: null, prompt: '成功' }];
  assert.equal(at(1, bands).prompt, '大失败');
  assert.deepEqual([at(2, bands).band, at(14, bands).band], [null, null]);
  assert.deepEqual([at(15, bands).prompt, at(20, bands).prompt], ['成功', '成功']);
});

test('面数随玩家状态：会话值优先，向下取整，取不到就带原因跳过', () => {
  const { world, field, session, roll } = boundWorld();
  assert.equal(roll().faces, 12);
  insertPersonaStateValue(db, world.id, { field_key: 'str', default_value_json: '8.9' });
  assert.equal(roll().faces, 8);
  insertSessionPersonaStateValue(db, session.id, world.id, { field_key: 'str', runtime_value_json: '30' });
  assert.equal(roll().faces, 30);
  const set = (json) => db.prepare('UPDATE session_persona_state_values SET runtime_value_json = ? WHERE session_id = ?').run(json, session.id);
  for (const json of ['-3', '0', '1', '1.9', '"abc"', '""', 'true']) {
    set(json);
    const result = roll();
    assert.equal(result.value, null, json);
    assert.match(result.skipped, /力量/, json);
  }
  set('1e300');
  assert.equal(roll().faces, MAX_FACES);
  set('10');
  db.prepare("UPDATE persona_state_fields SET field_key = 'power', label = '气力' WHERE id = ?").run(field.id);
  assert.deepEqual(roll().binding, { label: '气力', value: 10 });
  db.prepare("UPDATE persona_state_fields SET type = 'text' WHERE id = ?").run(field.id);
  assert.match(roll().skipped, /不是数值/);
  db.prepare('DELETE FROM persona_state_fields WHERE id = ?').run(field.id);
  assert.match(roll().skipped, /已不存在/);
});

test('绑定失效的骰子仍能改名停用，但不能绑到别的世界或非数值字段', () => {
  const { world, field, die } = boundWorld();
  const other = boundWorld();
  assert.throws(() => updateDie(die.id, { field_id: other.field.id }), /数值类/);
  assert.throws(() => createDie(world.id, { name: 'x', face_source: 'persona_state' }), /数值类/);
  db.prepare('DELETE FROM persona_state_fields WHERE id = ?').run(field.id);
  const updated = updateDie(die.id, { name: '改名', enabled: 0 });
  assert.deepEqual([updated.name, updated.enabled, updated.face_source, updated.field_id], ['改名', 0, 'persona_state', null]);
  const fixedDie = updateDie(die.id, { face_source: 'fixed', faces: 6 });
  assert.deepEqual([fixedDie.face_source, fixedDie.faces], ['fixed', 6]);
});

test('排序只影响本世界；删除世界连带删除骰子', () => {
  const world = insertWorld(db);
  const ids = ['甲', '乙', '丙'].map((name) => createDie(world.id, { name }).id);
  reorderDice(insertWorld(db).id, [...ids].reverse());
  assert.deepEqual(listDice(world.id).map((die) => die.id), ids);
  reorderDice(world.id, [...ids].reverse());
  assert.deepEqual(listDice(world.id).map((die) => die.id), [...ids].reverse());
  deleteDie(ids[0]);
  assert.equal(listDice(world.id).length, 2);
  db.prepare('DELETE FROM worlds WHERE id = ?').run(world.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM world_dice WHERE world_id = ?').get(world.id).n, 0);
});

test('世界卡往返保留骰子和绑定；旧卡、失效绑定可导入，非法骰子整卡拒绝', () => {
  const { world } = boundWorld();
  createDie(world.id, { name: '命运', trigger_mode: 'auto', enabled: 0, bands: [{ min: 1, max: 1, prompt: '厄运' }] });
  const card = structuredClone(exportWorld(world.id));
  assert.equal(card.dice[0].field_key, 'str');
  const copy = importWorld(card);
  const dice = listDice(copy.id);
  assert.equal(dice[0].field_label, '力量');
  assert.notEqual(dice[0].field_id, listDice(world.id)[0].field_id);
  assert.deepEqual(exportWorld(copy.id).dice, card.dice);

  const { dice: _dice, ...legacy } = card;
  assert.deepEqual(listDice(importWorld(legacy).id), []);
  const orphan = listDice(importWorld({ ...card, persona_state_fields: [], personas: [] }).id)[0];
  assert.deepEqual([orphan.face_source, orphan.field_id], ['persona_state', null]);

  const before = db.prepare('SELECT COUNT(*) AS n FROM worlds').get().n;
  assert.throws(() => importWorld({ ...card, dice: [{ name: 'x', bands: [{ min: 3, max: 1 }] }] }), /dice\[0\]/);
  assert.throws(() => importWorld({ ...card, dice: 'x' }), /dice/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM worlds').get().n, before);
});

test('注入文本只含命中且有提示词的骰子，并替换变量', () => {
  const tv = (text) => text.replaceAll('{{user}}', '阿青');
  const hit = { name: '撬锁', faces: 12, value: 3, prompt: '{{user}} 掷出 {{点数}}/{{面数}}，花费 $& 金币', skipped: null };
  const text = renderDiceSection({ results: [hit, { ...hit, name: '空档', prompt: '' }, { ...hit, name: '跳过', skipped: '停用' }] }, tv);
  assert.match(text, /^<dice_result>\n[\s\S]*<\/dice_result>$/);
  assert.match(text, /阿青 掷出 3\/12，花费 \$& 金币/);
  assert.doesNotMatch(text, /空档|跳过/);
  assert.equal(renderDiceSection(null, tv), '');
  assert.equal(renderDiceSection({ results: [] }, tv), '');
});

test('旧库升级：补上掷骰列，重复启动不出错', () => {
  const old = createTestSandbox('dice-migration');
  try {
    old.db.exec('ALTER TABLE messages DROP COLUMN dice_rolls; DROP TABLE world_dice;');
    old.db.pragma(`user_version = ${old.db.pragma('user_version', { simple: true }) - 1}`);
    initSchema(old.db);
    // guard-allow(tests): 连续执行两次，验证升级重复执行不出错
    initSchema(old.db);
    assert.ok(old.db.pragma('table_info(messages)').some((column) => column.name === 'dice_rolls'));
    assert.equal(old.db.prepare('SELECT COUNT(*) AS n FROM world_dice').get().n, 0);
  } finally {
    old.cleanup();
  }
});
