// 机制检查：新建世界时，找出不会动、没人用、连不成环的状态、骰子和条目，附在写入回执里让模型接着补。
//
// 要连成的环：玩家行动 → 骰子 → 状态变化 → state 条目带来新处境。只看结构，不评价文笔。

import { getAllWorldEntries } from '../../../backend/db/queries/prompt-entries.js';
import { listConditionsByEntryIds } from '../../../backend/db/queries/entry-conditions.js';
import { getCharacterStateValuesByCharacterIds } from '../../../backend/db/queries/character-state-values.js';
import { getCharactersByWorldId } from '../../../backend/db/queries/characters.js';
import { getPersonaStateValuesWithFields } from '../../../backend/db/queries/persona-state-values.js';
import { getPersonasByWorldId } from '../../../backend/db/queries/personas.js';
import { getWorldById } from '../../../backend/services/worlds.js';
import { listDice } from '../../../backend/services/dice.js';

import { parseStoredValue } from './common.js';
import { cardGaps, castProblems, leftoverPlaceholders } from './card-gaps.js';
import { designProblems, finalReading, ledgerReminder } from './design-review.js';
import { bandsView, oddsWarnings } from './dice.js';
import { listFieldRows } from './fields.js';

const SCOPES = { world: '世界', persona: '玩家', character: '角色' };
const BUILT_IN = new Set(['世界.天气']);
const quote = (names) => names.map((name) => `「${name}」`).join('');

// 各字段的初始值：世界层、玩家层一份，角色层每个角色一份
function initialValues(worldId, characters) {
  const persona = new Map(getPersonaStateValuesWithFields(worldId).map((row) => [row.field_key, row.default_value_json]));
  const saved = getCharacterStateValuesByCharacterIds(characters.map((c) => c.id));
  const plain = (row, raw) => {
    const value = parseStoredValue(row.type, raw ?? row.default_value);
    return value == null ? null : String(value);
  };
  return {
    world: (row) => [plain(row)],
    persona: (row) => [plain(row, persona.get(row.field_key))],
    character: (row) => characters.map((c) => plain(row, saved[c.id].find((v) => v.field_key === row.field_key)?.default_value_json)),
  };
}

function loadFields(worldId, characters) {
  const initial = initialValues(worldId, characters);
  return Object.entries(SCOPES).flatMap(([target, scope]) => listFieldRows(worldId, target).map((row) => ({
    name: `${scope}.${row.label}`, label: row.label, type: row.type, min: row.min_value, max: row.max_value,
    moves: row.update_mode === 'llm_auto', rule: row.update_instruction ?? '', initial: initial[target](row),
  }))).filter((field) => !BUILT_IN.has(field.name));
}

function loadParts(worldId) {
  const entries = getAllWorldEntries(worldId);
  const characters = getCharactersByWorldId(worldId);
  const fields = loadFields(worldId, characters);
  const dice = listDice(worldId).map((die) => ({
    id: die.id,
    prompts: Object.entries(bandsView(die.bands)),
    warnings: oddsWarnings(die),
    name: die.name,
    manual: die.trigger_mode === 'manual',
    faces: die.face_source === 'persona_state' ? `玩家.${die.field_label}` : null,
    text: die.bands.map((band) => band.prompt).join('\n'),
  }));
  const conditions = listConditionsByEntryIds(entries.filter((e) => e.trigger_type === 'state').map((e) => e.id));
  const conditionRows = [...conditions.values()].flat();
  const watched = new Set(conditionRows.map((c) => c.target_field.split('.').slice(0, 2).join('.')));
  return {
    entries, fields, dice, watched, characters, conditions: conditionRows,
    attitudes: fields.filter((f) => f.name.startsWith('角色.') && f.type === 'number').map((f) => ({ label: f.label, max: f.max, values: f.initial })),
    personas: getPersonasByWorldId(worldId).filter((p) => p.name?.trim()),
  };
}

function missingParts({ entries, fields, dice, personas, characters }) {
  const count = (type) => entries.filter((e) => e.trigger_type === type).length;
  const checks = [
    [count('always') > 0, 'always 条目（前提与当前局势）'],
    [count('keyword') > 0, 'keyword 条目（地点、势力、物品）'],
    [count('llm') > 0, 'llm 条目（长期压力、隐藏事实）'],
    [count('state') > 0, 'state 条目（状态到阈值时的新处境）'],
    [dice.some((d) => d.manual), 'manual 骰子（玩家行动的成败）'],
    [dice.some((d) => !d.manual), 'auto 骰子（不请自来的意外）'],
    [fields.filter((f) => f.name.startsWith('玩家.')).length > 1, '至少两个玩家层状态（一个会耗尽，一个靠它掷骰）'],
    [personas.length > 0, '玩家卡'],
    [characters.length > 0, '角色卡'],
  ];
  return checks.filter(([present]) => !present).map(([, name]) => name);
}

const mentions = (text, field) => text.includes(field.label);

// 被骰子后果改到、被条件盯着的状态必须会变；只决定面数的可以是固定能力
function brokenLinks({ entries, fields, dice, watched }) {
  const rolled = new Set(fields.filter((f) => dice.some((d) => mentions(d.text, f))).map((f) => f.name));
  const drivers = new Set([...watched, ...rolled, ...dice.map((d) => d.faces)]);
  const narrated = (f) => entries.some((e) => mentions(e.content ?? '', f)) || fields.some((other) => other !== f && mentions(other.rule, f));
  const named = (rows) => quote(rows.map((row) => row.name));
  const frozen = fields.filter((f) => !f.moves && (rolled.has(f.name) || watched.has(f.name)));
  const idle = fields.filter((f) => !drivers.has(f.name) && !narrated(f));
  const hollow = dice.filter((d) => d.manual && !fields.some((f) => mentions(d.text, f)));
  const open = dice.length > 0 && watched.size > 0 && ![...rolled].some((name) => watched.has(name));
  return [
    frozen.length > 0 && `${named(frozen)}要被骰子改动或触发条目，却没有 update_instruction，数值不会变 → update 补上`,
    hollow.length > 0 && `骰子${named(hollow)}掷完不改变任何状态 → 在 bands 里写明哪个状态增减多少，状态名照抄字段标签`,
    idle.length > 0 && `${named(idle)}没有任何条目或骰子用到 → 给它加一条 state 条目，或写进骰子后果`,
    ...dice.flatMap((d) => d.warnings),
    open && '骰子改变的状态没有一个会触发 state 条目 → 让条目条件引用骰子会改的状态',
  ].filter(Boolean);
}

// 附在回执后的一段话；没有问题时说明已通过。
function mechanicsNote(worldId, session) {
  const { design } = session;
  const parts = loadParts(worldId);
  const missing = missingParts(parts);
  const problems = [...brokenLinks(parts), ...castProblems(parts), ...leftoverPlaceholders(parts), ...designProblems(design, parts), ...cardGaps(worldId, parts)];
  if (missing.length === 0 && problems.length === 0) {
    const reading = session.finalReadingAsked ? '' : finalReading(design, parts);
    session.finalReadingAsked = true;
    return ['\n机制检查：通过', reading].filter(Boolean).join('\n');
  }
  return [
    '',
    ...(missing.length > 0 ? [`还没有：${missing.join('、')}`] : []),
    ...(problems.length > 0 ? [`机制检查，回复用户前改好：\n${problems.map((p) => `- ${p}`).join('\n')}`] : []),
    ...[ledgerReminder(design, parts)].filter(Boolean),
  ].join('\n');
}

/** 执行写入；这次运行里新建的世界在回执后附上机制检查，用户原有的世界不去评判。 */
export async function withMechanics(session, write) {
  const note = () => (session.reviewWorldId && session.reviewWorldId === session.worldId && getWorldById(session.worldId)
    ? mechanicsNote(session.worldId, session) : '');
  try {
    return `${await write()}${note()}`;
  } catch (err) {
    if (err?.partial) err.message += note();
    throw err;
  }
}
