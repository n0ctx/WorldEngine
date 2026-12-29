/**
 * state-memory-render.js — 状态记忆的相关实体选取与注入文本渲染
 *
 * 不调用模型，只读数据库当前视图。三类用途：
 *   1. selectRelevantEntities：按规则选出与当前轮相关的实体（供 renderStoryState 使用）；
 *   2. renderStoryState：渲染注入主模型的 `<story_state>` 段（受 token 预算约束）；
 *   3. 状态更新调用（下一节点使用）的辅助文本：renderEntityDirectory /
 *      renderEntityDetailsForUpdate / renderEntityProfileText。
 *
 * 对外接口：
 *   selectRelevantEntities(sessionId, { userMessage, lastAssistant }) → [{ entityId, reason }]
 *   renderStoryState(sessionId, { worldId, userMessage, lastAssistant, budget }) → string
 *   renderEntityDirectory(sessionId, budget = STATE_DIRECTORY_BUDGET) → string
 *   renderEntityDetailsForUpdate(sessionId, entityIds, { worldId, mainCharacterEntityId }) → string
 *   renderEntityProfileText(sessionId, entityId, { worldId }) → string
 */

import {
  listCurrentEntities,
  getEntityDetails,
  listCurrentRelations,
  listActiveThreads,
  listSceneThreads,
  getCurrentWorldProfile,
  getLatestPresence,
  getCurrentThreadEvidenceStatus,
} from '../db/queries/state-memory.js';
import { getEntityStateValues } from '../db/queries/session-entity-state-values.js';
import { getCharacterStateFieldsByWorldId } from '../db/queries/character-state-fields.js';
import { getCharacterById } from '../db/queries/characters.js';
import {
  getProfileFieldDefinitions,
  resolveActiveProfileFields,
  isPlaceholderValue,
  DYNAMIC_LOCATION_KEY,
} from './state-memory-schema.js';
import { currentWorldDate, deriveAge, formatSystemWorldTime, isPastWorldDeadline, parseWorldDate } from '../utils/world-date.js';
import { countTokens } from '../utils/token-counter.js';
import { STATE_DIRECTORY_BUDGET, STATE_NAME_MATCH_MIN, STATE_PROFILE_FILL_PER_ROUND, THREAD_NO_DEADLINE } from '../utils/constants.js';
export { renderRelevantThreadsForUpdate } from './state-thread-relevance.js';

const STORY_STATE_HINT = '以下是当前场景相关人物与事物的既定设定和现状。人物的身份、外貌、性格、说话方式必须与此一致；列出不代表必须登场。';
const THREAD_HINT = '在场人物相关的进行中事项，这轮可以推进一步或收束；用户这轮明确在做别的事时顺着用户，不要硬插。';
const NON_CHARACTER_TYPE_LABELS = { location: '地点', item: '物品', faction: '组织', other: '其他' };
const AFFILIATION_PREDICATES = ['成员', '持有者'];
const DEFAULT_STORY_STATE_BUDGET = 3000;

// ============================
// 相关实体选取
// ============================

/**
 * 按优先级选出与当前轮相关的实体（不含 player 与 retired）：
 * 1. 上一轮在场实体；2. 当前地点实体 + 位置指向该地点的角色；
 * 3. 用户消息与上一条 AI 回复中提到名字/别名的实体；4. 置顶实体；
 * 5. 与 1~4 中角色有关的进行中事项参与方，以及这些角色当前持有的物品。
 */
export function selectRelevantEntities(sessionId, { userMessage, lastAssistant } = {}) {
  const entities = listCurrentEntities(sessionId).filter((e) => e.status === 'active' && e.type !== 'player');
  const byId = new Map(entities.map((e) => [e.entity_id, e]));
  const selected = new Map();
  const add = (entityId, reason) => {
    if (!entityId || !byId.has(entityId) || selected.has(entityId)) return;
    selected.set(entityId, reason);
  };

  const presence = getLatestPresence(sessionId);
  (presence ? presence.entity_ids : []).forEach((id) => add(id, 'presence'));

  // 2. 当前地点实体，以及动态状态「位置」指向该地点的角色
  const worldProfile = getCurrentWorldProfile(sessionId);
  if (worldProfile.location_entity_id) add(worldProfile.location_entity_id, 'location');
  const characters = entities.filter((e) => e.type === 'character');
  const characterDetails = getEntityDetails(sessionId, characters.map((e) => e.entity_id));
  characters
    .filter((e) => characterDetails[e.entity_id]?.dynamic?.[DYNAMIC_LOCATION_KEY] === worldProfile.location)
    .forEach((e) => add(e.entity_id, 'location'));

  // 3. 用户消息与上一条 AI 回复中提到名字/别名的实体：候选按从长到短排序，命中后占用文本片段
  const mentionText = `${userMessage ?? ''}\n${lastAssistant ?? ''}`;
  const occupied = [];
  entities
    .flatMap((e) => [e.name, ...JSON.parse(e.aliases_json || '[]')]
      .filter((name) => name && name.length >= STATE_NAME_MATCH_MIN)
      .map((name) => ({ entityId: e.entity_id, text: name })))
    .sort((a, b) => b.text.length - a.text.length)
    .forEach((candidate) => matchMention(mentionText, candidate, occupied, add));

  // 4. 置顶实体
  entities.filter((e) => e.pinned).forEach((e) => add(e.entity_id, 'pinned'));

  // 5. 与 1~4 中角色有关的进行中事项参与方，以及这些角色当前持有的物品
  const characterIds = [...selected.keys()].filter((id) => byId.get(id)?.type === 'character');
  listCurrentRelations(sessionId, characterIds)
    .filter((r) => r.predicate === '持有者' && r.object_id && characterIds.includes(r.object_id))
    .forEach((r) => add(r.subject_id, 'held-item'));
  listActiveThreads(sessionId, characterIds).forEach((thread) => {
    JSON.parse(thread.participants_json || '[]').forEach((participantId) => add(participantId, 'thread'));
  });

  return [...selected.entries()].map(([entityId, reason]) => ({ entityId, reason }));
}

/** 按从长到短的候选顺序匹配一次：命中后占用该文本片段，不再被更短的名字重复匹配。 */
function matchMention(text, { entityId, text: name }, occupied, add) {
  let idx = text.indexOf(name);
  while (idx !== -1) {
    const end = idx + name.length;
    if (!occupied.some(([s, e]) => idx < e && end > s)) {
      occupied.push([idx, end]);
      add(entityId, 'mention');
      return;
    }
    idx = text.indexOf(name, idx + 1);
  }
}

// ============================
// 通用取值辅助
// ============================

function decodeProfileValue(field) {
  if (!field) return null;
  try {
    return JSON.parse(field.value_json);
  } catch {
    return field.value_json;
  }
}

function formatRuntimeValue(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { value = raw; }
  }
  if (Array.isArray(value)) return value.join('、');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}:${v}`).join('，');
  return String(value);
}

/** 某世界（或未指定世界时全量）某实体类型当前启用的档案字段 key 集合。 */
function resolveActiveKeySet(worldId, type) {
  const keys = worldId ? resolveActiveProfileFields(worldId, type) : getProfileFieldDefinitions(type).map((f) => f.key);
  return new Set(keys);
}

/** 该世界 nearby_enabled=1 的角色字段；未指定世界时为空。 */
function resolveWorldCharacterFields(worldId) {
  return worldId ? getCharacterStateFieldsByWorldId(worldId).filter((f) => f.nearby_enabled) : [];
}

function activeProfileKeysFactory(worldId) {
  const cache = new Map();
  return (type) => {
    if (!cache.has(type)) cache.set(type, resolveActiveKeySet(worldId, type));
    return cache.get(type);
  };
}

// ============================
// 档案字段 → 展示片段
// ============================

/** 该档案字段停用时返回 null，否则解码出原始值（未必是数组）。 */
function pickActiveField(profile, activeKeys, key) {
  return activeKeys.has(key) ? decodeProfileValue(profile[key]) : null;
}

/** 同上，但只在值是非空数组时返回，否则 null（用于 list 类字段）。 */
function pickActiveList(profile, activeKeys, key) {
  const value = pickActiveField(profile, activeKeys, key);
  return Array.isArray(value) && value.length ? value : null;
}

function buildIdentityParts(profile, activeKeys, worldDate) {
  const gender = pickActiveField(profile, activeKeys, 'gender');
  const species = pickActiveField(profile, activeKeys, 'species');
  const occupation = pickActiveField(profile, activeKeys, 'occupation');
  const origin = pickActiveField(profile, activeKeys, 'origin');
  const socialIdentity = pickActiveList(profile, activeKeys, 'social_identity');
  const birthDate = pickActiveField(profile, activeKeys, 'birth_date');
  const ageRecorded = pickActiveField(profile, activeKeys, 'age_recorded');
  const ageResult = deriveAge({ birth_date: birthDate || undefined, age_recorded: ageRecorded || undefined }, worldDate);
  const core = [gender, ageResult ? ageResult.text : '', species, occupation].filter(Boolean).join('，');
  return {
    core,
    origin: origin ? `出身${origin}` : '',
    social: socialIdentity ? socialIdentity.join('、') : '',
  };
}

function buildAppearanceParts(profile, activeKeys) {
  const attractiveness = pickActiveField(profile, activeKeys, 'attractiveness');
  const bits = ['height', 'weight', 'hair', 'eyes']
    .map((key) => pickActiveField(profile, activeKeys, key))
    .filter(Boolean);
  const features = pickActiveList(profile, activeKeys, 'appearance_features');
  const body = pickActiveList(profile, activeKeys, 'body_features');
  return {
    attractiveness: attractiveness ? `颜值：${attractiveness}` : '',
    core: bits.join('，'),
    features: features ? `外貌特征：${features.join('、')}` : '',
    body: body ? `身材特征：${body.join('、')}` : '',
  };
}

function buildPersonalityParts(profile, activeKeys) {
  const traits = pickActiveList(profile, activeKeys, 'core_traits');
  const habits = pickActiveList(profile, activeKeys, 'behavioral_patterns');
  const speech = pickActiveList(profile, activeKeys, 'speech_style');
  return {
    traits: traits ? traits.join('、') : '',
    habits: habits ? habits.join('、') : '',
    speech: speech ? speech.join('、') : '',
  };
}

/** relations 中 matchField===matchValue 且谓词命中的另一侧实体名字列表。 */
function buildAffiliationText(entityId, relations, nameOf) {
  const memberOf = relations
    .filter((r) => r.subject_id === entityId && r.predicate === '成员' && r.object_id)
    .map((r) => nameOf(r.object_id))
    .filter(Boolean);
  const held = relations
    .filter((r) => r.object_id === entityId && r.predicate === '持有者' && r.subject_id)
    .map((r) => nameOf(r.subject_id))
    .filter(Boolean);
  const parts = [];
  if (memberOf.length) parts.push(`所属：${memberOf.join('、')}（成员）`);
  if (held.length) parts.push(`持有：${held.join('、')}`);
  return parts.join('｜');
}

function buildStatusText(dynamic) {
  const entries = Object.entries(dynamic || {});
  if (entries.length === 0) return '';
  entries.sort((a, b) => {
    if (a[0] === DYNAMIC_LOCATION_KEY) return -1;
    if (b[0] === DYNAMIC_LOCATION_KEY) return 1;
    return 0;
  });
  return entries.map(([k, v]) => `${k}=${v}`).join('；');
}

function buildFieldsText(entityValues, userFields) {
  const bits = [];
  for (const field of userFields) {
    const source = entityValues[field.field_key] ?? field.default_value;
    if (source == null || source === '') continue;
    bits.push(`${field.label}=${formatRuntimeValue(source)}`);
  }
  return bits.join('；');
}

function buildSimpleEntityBlock(entity, details) {
  const activeKeys = new Set(getProfileFieldDefinitions(entity.type).map((f) => f.key));
  const profile = details.profile || {};
  const description = activeKeys.has('description') ? decodeProfileValue(profile.description) : null;
  const status = buildStatusText(details.dynamic);
  const label = NON_CHARACTER_TYPE_LABELS[entity.type] ?? entity.type;
  const bits = [];
  if (description) bits.push(`概述：${description}`);
  if (status) bits.push(`现状：${status}`);
  const header = `【${entity.name}】${label}`;
  return bits.length ? `${header}｜${bits.join('｜')}` : header;
}

function buildCharacterHeader(entity, presenceIds) {
  const aliases = JSON.parse(entity.aliases_json || '[]');
  const bits = [];
  if (aliases.length) bits.push(`别名：${aliases.join('、')}`);
  if (presenceIds.has(entity.entity_id)) bits.push('在场');
  return bits.length ? `【${entity.name}】${bits.join('｜')}` : `【${entity.name}】`;
}

// ============================
// story_state：角色区块（带预算裁剪）
// ============================

/** 身份、颜值、说话方式固定保留；可选字段在实际渲染时才写入。 */
function buildCharacterState(entity, ctx, fragments, profileOnly = false) {
  const id = entity.entity_id;
  const { profile, dynamic } = ctx.details[id] || { profile: {}, dynamic: {} };
  const active = ctx.activeProfileKeys(entity.type);
  const identity = buildIdentityParts(profile, active, ctx.worldDate);
  const appearance = buildAppearanceParts(profile, active);
  const personality = buildPersonalityParts(profile, active);
  const state = {
    header: profileOnly ? `【${entity.name}】` : buildCharacterHeader(entity, ctx.presenceIds),
    identityCore: identity.core,
    appearanceAttractiveness: appearance.attractiveness,
    speechText: personality.speech,
  };
  const bucket = ctx.presenceIds?.has(id) ? 1 : 2;
  const add = (key, text, priority = bucket) => {
    if (text) fragments.push({ bucket: priority, state, key, text, cue: priority === 3 ? text : '' });
  };
  add('identityOrigin', identity.origin);
  add('identitySocial', identity.social);
  add('appearanceCore', appearance.core);
  add('appearanceFeatures', appearance.features);
  add('appearanceBody', appearance.body);
  add('traitsText', personality.traits);
  add('habitsText', personality.habits);
  add('backgroundText', pickActiveList(profile, active, 'background')?.join('；'));
  add('outfitText', pickActiveList(profile, active, 'outfit')?.join('、'));
  if (profileOnly) return state;
  add('affiliationText', buildAffiliationText(id, ctx.relations, ctx.nameOf));
  add('statusText', buildStatusText(dynamic), 3);
  add('fieldsText', buildFieldsText(ctx.fieldValues[id] || {}, ctx.userFields), 3);
  return state;
}

function finalizeCharacterBlock(state) {
  const lines = [];

  const identityBits = [state.identityCore, state.identityOrigin].filter(Boolean);
  let identityLine = identityBits.length ? `身份：${identityBits.join('，')}` : '';
  if (state.identitySocial) {
    identityLine = identityLine ? `${identityLine}；社会身份：${state.identitySocial}` : `社会身份：${state.identitySocial}`;
  }
  if (identityLine) lines.push(identityLine);

  const appearanceBits = [
    state.appearanceAttractiveness, state.appearanceCore, state.appearanceFeatures, state.appearanceBody,
  ].filter(Boolean);
  if (appearanceBits.length) lines.push(`外貌：${appearanceBits.join('；')}`);
  if (state.outfitText) lines.push(`穿着：${state.outfitText}`);

  const personalityBits = [
    state.traitsText ? `性格：${state.traitsText}` : '',
    state.habitsText ? `习惯：${state.habitsText}` : '',
    state.speechText ? `说话：${state.speechText}` : '',
  ].filter(Boolean);
  if (personalityBits.length) lines.push(personalityBits.join('；'));

  if (state.backgroundText) lines.push(`经历：${state.backgroundText}`);
  if (state.affiliationText) lines.push(state.affiliationText);
  if (state.statusText) lines.push(`现状：${state.statusText}`);
  if (state.fieldsText) lines.push(`字段：${state.fieldsText}`);

  if (lines.length === 0) return '';
  return [state.header, ...lines].join('\n');
}

// ============================
// story_state：关系 / 事项 / 世界时间地点 / 玩家行
// ============================

function buildRelationLines(relations, nameOf) {
  return relations
    .filter((r) => !AFFILIATION_PREDICATES.includes(r.predicate))
    .map((r) => {
      const subject = nameOf(r.subject_id);
      const object = r.object_id ? nameOf(r.object_id) : (r.object_value ?? '');
      if (!subject || !object) return null;
      return { bucket: 4, text: `关系：${subject} —${r.predicate}→ ${object}`, cue: `${r.predicate} ${object}` };
    })
    .filter(Boolean);
}

function buildThreadLines(threads, nameOf, sessionId) {
  const verifiedEvidence = getCurrentThreadEvidenceStatus(sessionId, threads);
  return threads.map((t) => {
    const participants = JSON.parse(t.participants_json || '[]').map(nameOf).filter(Boolean);
    const deadline = t.deadline && t.deadline !== THREAD_NO_DEADLINE ? `，期限 ${t.deadline}` : '';
    const source = verifiedEvidence.has(t.thread_id)
      ? `，原文依据「${t.evidence_quote}」`
      : '';
    return {
      bucket: 5, cue: t.content,
      text: `进行中：［${t.kind}］${t.content}（${participants.join('、')}，第 ${t.opened_round} 轮起${deadline}${source}）`,
    };
  });
}

function buildWorldHeaderText(worldProfile) {
  const bits = [];
  if (worldProfile.time) bits.push(`时间：${worldProfile.time}`);
  if (worldProfile.location) bits.push(`地点：${worldProfile.location}`);
  return bits.join('｜');
}

/** 当前全部实体（含 retired）及按 entityId 查名字的索引，供渲染函数共用。 */
function buildEntityIndex(sessionId) {
  const allEntities = listCurrentEntities(sessionId);
  const byId = new Map(allEntities.map((e) => [e.entity_id, e]));
  return { allEntities, byId, nameOf: (id) => byId.get(id)?.name ?? '' };
}

/**
 * 玩家行（位置、穿着）：不受选取规则影响、不参与预算裁剪，固定跟在世界时间地点之后。
 * 世界里有同义玩家字段（导致 outfit 停用）时不输出穿着。
 */
function buildPlayerLine(sessionId, worldId, player) {
  if (!player) return '';
  const detail = getEntityDetails(sessionId, [player.entity_id])[player.entity_id];
  const location = detail?.dynamic?.[DYNAMIC_LOCATION_KEY];
  const outfit = pickActiveList(detail?.profile || {}, resolveActiveKeySet(worldId, 'player'), 'outfit')?.join('、');
  const bits = [location ? `位置：${location}` : '', outfit ? `穿着：${outfit}` : ''].filter(Boolean);
  return bits.length ? `【${player.name}】${bits.join('｜')}` : '';
}

function buildRenderContext(sessionId, { worldId, selectedIds, worldProfile, nameOf, userMessage }) {
  const details = getEntityDetails(sessionId, selectedIds);
  const relations = listCurrentRelations(sessionId, selectedIds);
  const threads = listSceneThreads(sessionId, selectedIds, Boolean(userMessage && worldProfile.time));
  const presence = getLatestPresence(sessionId);
  const presenceIds = new Set(presence ? presence.entity_ids : []);
  const fieldValues = getEntityStateValues(sessionId, selectedIds);
  const userFields = resolveWorldCharacterFields(worldId);
  const worldDate = currentWorldDate(worldProfile.time);
  return {
    details, relations, threads, presenceIds, fieldValues, userFields, worldDate, nameOf,
    activeProfileKeys: activeProfileKeysFactory(worldId),
  };
}

/** 仍按原始片段计费：同一角色的标题仅收一次。首轮保留旧策略的前缀，重排时可跳过长片段。 */
function packFragments(fragments, remaining, skipOversized = false) {
  const packed = [];
  const charged = new Set();
  for (const fragment of fragments) {
    const { state, text } = fragment;
    const header = state && !state.required && !charged.has(state) ? state.header : '';
    const cost = countTokens(header) + countTokens(text);
    if (cost > remaining) {
      if (skipOversized) continue;
      break;
    }
    remaining -= cost;
    charged.add(state);
    packed.push(fragment);
  }
  return packed;
}

// 只匹配本轮具体词，不拿参与者名单、核验引文、上一轮正文或常用写作指令当线索。
const GENERIC_WORDS = new Set((
  '继续 续写 接着 然后 开始 现在 这里 那里 这个 那个 什么 怎么 为什么 自己 他们 她们 我们 你们 ' +
  '已经 还是 不要 不能 需要 可以 应该 一下 一个 看到 看着 说话 动作 对话 描写 人物 角色 关系 ' +
  '保持 节奏 情节 剧情 故事 发展 推进 细节 场景 心理 内心 视角 第一人称 第三人称 章节 下章 写下 一章 ' +
  '写下去 一段 重复 前文 上文 对白 回答 反应 聚焦 选择 哪儿 哪里 没有 只是 依然 如何 转身 走进 伏笔 人称 写作 风格 语气 语言 叙事 展开 自然 内容 表现'
).split(' '));

// 长篇粘贴只取首尾线索，限制分词及反复试排的成本。
const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const CUE_WINDOW = 512;
const MAX_TRIALS = 16;

function turnWords(userMessage, omitNegated = false) {
  const words = new Set();
  let cue = userMessage.length > 2 * CUE_WINDOW
    ? userMessage.slice(0, CUE_WINDOW) + '\n' + userMessage.slice(-CUE_WINDOW)
    : userMessage;
  if (omitNegated) {
    cue = cue.split(/[。！？；，,.!?;\n]/u)
      .filter(s => !/别提|不提|不要|跳过|略过|不再|别再|忽略|别管|不管|不想|先不|别写/.test(s)).join('\n');
  }
  let previous = '';
  for (const { segment, isWordLike } of wordSegmenter.segment(cue)) {
    // 分词器会把「密信」「玉玺」这类物名拆成单字；只拼相邻实字，不跨标点或虚词。
    const single = /^\p{Script=Han}$/u.test(segment) && !/[我你他她它的了着是有在给让把说问要写请呢吗吧]/u.test(segment);
    const word = single ? previous + segment : segment;
    previous = single ? segment : '';
    if (isWordLike && word.length >= 2 && !GENERIC_WORDS.has(word)) words.add(word);
  }
  return [...words];
}

function rankByCue(fragments, words) {
  const scores = new Map();
  for (const fragment of fragments) {
    if (!fragment.cue) continue;
    const hits = words.filter((word) => fragment.cue.includes(word));
    if (hits.length) scores.set(fragment, hits.length);
  }
  return scores;
}

/** 只用本轮具体事物匹配正文。人名、泛指承诺和明确要求略过的内容不触发旧事。 */
function expiredLines(threads, byId, userMessage, time) {
  const now = parseWorldDate(time);
  const words = turnWords(userMessage, true);
  if (!now || !words.length) return [];
  const lines = [];
  for (const thread of threads) {
    if (!isPastWorldDeadline(thread.deadline, now)) continue;
    const people = JSON.parse(thread.participants_json || '[]').map(id => byId.get(id)).filter(Boolean);
    const names = people.flatMap(e => [e.name, ...JSON.parse(e.aliases_json || '[]')]);
    const hits = words.filter(w => !/^(承诺|答应|债务|事情|以前|之前|当时|当初|后来|记得|期限|过期)$/.test(w)
      && !names.some(name => name.includes(w)) && thread.content.includes(w));
    if (!hits.length) continue;
    const who = people.length ? `${people.map(e => e.name).join('、')}，` : '';
    lines.push({
      hits: hits.length,
      text: `期限已过：［${thread.kind}］${thread.content}（${who}原期限 ${thread.deadline}，结果未知，勿推断后果）`,
    });
  }
  return lines.sort((a, b) => b.hits - a.hits);
}

/** 同一份快照可反复试排，按原始顺序输出，不重复查询状态或核验依据。 */
class StoryStateDraft {
  characters = new Map();
  fragments = [];

  constructor(headerText, playerLine, selectedIds) {
    this.headerText = headerText;
    this.playerLine = playerLine;
    this.selectedIds = selectedIds;
  }

  render(packed) {
    const { fragments, characters, headerText, playerLine, selectedIds } = this;
    const included = new Set(packed);
    const output = new Map();
    const lines = [];
    let hint = STORY_STATE_HINT;
    for (const fragment of fragments) {
      const { state, key, text, entityId, bucket } = fragment;
      if (state) state[key] = included.has(fragment) ? text : '';
      else if (included.has(fragment)) {
        if (entityId) output.set(entityId, text);
        else lines.push(text);
        if (bucket === 5) hint = STORY_STATE_HINT + THREAD_HINT;
      }
    }
    for (const [id, state] of characters) output.set(id, finalizeCharacterBlock(state));
    const body = [headerText, playerLine, ...selectedIds.map((id) => output.get(id)), ...lines]
      .filter(Boolean).join('\n');
    return body ? `<story_state hint="${hint}">\n${body}\n</story_state>` : '';
  }

  /** 旧前缀的完整渲染就是上限，包含首条事项引入的提示、字段标签与换行。 */
  fit(remaining, userMessage, renderText, expired, byId, time) {
    const { packed, ...previous } = this.fitCurrent(remaining, userMessage, renderText);
    if (!packed.length || !expired.length) return previous;
    const candidates = expiredLines(expired, byId, userMessage, time);
    if (!candidates.length) return previous;

    // 只用经历、穿着换旧事。短片段先试，避免大段经历挡住后面的短衣着；输出顺序不变。
    const optional = packed.filter(f => f.key === 'backgroundText' || f.key === 'outfitText');
    if (!optional.length) return previous;
    optional.sort((a, b) => a.text.length - b.text.length);
    const replaceable = new Set(optional);
    const priority = packed.filter(f => !replaceable.has(f));
    // 旧重排结果而非配置额度决定上限，留一 token 抵消拼接取整。
    const ceiling = countTokens(previous.text) - 1;
    for (const line of candidates.slice(0, MAX_TRIALS)) {
      const trial = [...priority, line];
      if (packFragments(trial, remaining).length !== trial.length) continue;
      this.fragments.push(line);
      if (countTokens(renderText(this.render(trial))) > ceiling) continue;
      const result = this.refill(trial, optional, remaining, renderText, ceiling);
      return { text: result.text, baseline: previous.baseline ?? previous.text };
    }
    return previous;
  }

  fitCurrent(remaining, userMessage, renderText) {
    const { fragments } = this;
    const prefix = packFragments(fragments, remaining);
    const original = renderText(this.render(prefix));
    const unchanged = { text: original, packed: prefix };
    if (!userMessage || !prefix.length || prefix.length === fragments.length) return unchanged;
    const scores = rankByCue(fragments, turnWords(userMessage));
    if (!fragments.slice(prefix.length).some((f) => scores.has(f))) return unchanged;

    const ranked = [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a));
    const ceiling = countTokens(original);
    const priority = [];
    for (const candidate of ranked.slice(0, MAX_TRIALS)) {
      const trial = [...priority, candidate];
      if (packFragments(trial, remaining).length === trial.length && countTokens(renderText(this.render(trial))) <= ceiling) {
        priority.push(candidate);
      }
    }
    if (!priority.some((f) => !prefix.includes(f))) return unchanged;
    const optional = prefix.filter((f) => !priority.includes(f));
    return { ...this.refill(priority, optional, remaining, renderText, ceiling), baseline: original };
  }

  refill(priority, optional, remaining, renderText, ceiling) {
    const packed = packFragments([...priority, ...optional], remaining, true);
    // 片段只增不减；二分找能容纳的最长前缀，避免逐条重算整个输出。
    let low = priority.length;
    let high = packed.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (countTokens(renderText(this.render(packed.slice(0, mid)))) <= ceiling) low = mid;
      else high = mid - 1;
    }
    const kept = packed.slice(0, low);
    return { text: renderText(this.render(kept)), packed: kept };
  }
}

/** 世界时间地点、玩家行与角色身份核心、颜值、说话方式始终保留。 */
export function renderStoryState(sessionId, opts = {}) {
  return compileStoryState(sessionId, opts, text => text).text;
}

export function compileStoryState(sessionId, opts, renderText) {
  const { worldId, userMessage, lastAssistant, budget = DEFAULT_STORY_STATE_BUDGET } = opts;
  const worldProfile = getCurrentWorldProfile(sessionId);
  const headerText = buildWorldHeaderText(worldProfile);

  const { allEntities, byId, nameOf } = buildEntityIndex(sessionId);
  const activePlayer = allEntities.find((e) => e.type === 'player' && e.status === 'active') ?? null;
  const playerLine = buildPlayerLine(sessionId, worldId, activePlayer);

  const selection = selectRelevantEntities(sessionId, { userMessage, lastAssistant });
  const selectedIds = selection.map((s) => s.entityId).filter((id) => byId.has(id) && byId.get(id).type !== 'player');
  const ctx = buildRenderContext(sessionId, { worldId, selectedIds, worldProfile, nameOf, userMessage });

  const draft = new StoryStateDraft(headerText, playerLine, selectedIds);
  const { characters, fragments } = draft;
  let remaining = budget;

  selectedIds.forEach((entityId) => {
    const entity = byId.get(entityId);
    if (entity.type !== 'character') {
      const details = ctx.details[entityId] || { profile: {}, dynamic: {} };
      const block = buildSimpleEntityBlock(entity, details);
      fragments.push({ bucket: 2, entityId, text: block });
      return;
    }
    const state = buildCharacterState(entity, ctx, fragments);
    characters.set(entityId, state);
    const required = [state.identityCore, state.appearanceAttractiveness, state.speechText].filter(Boolean).join('\n');
    state.required = Boolean(required);
    if (required) remaining -= countTokens(state.header) + countTokens(required);
  });

  const active = ctx.threads.filter(t => t.status === 'active');
  const expired = ctx.threads.filter(t => t.status === 'expired');
  fragments.push(...buildRelationLines(ctx.relations, nameOf), ...buildThreadLines(active, nameOf, sessionId));
  fragments.sort((a, b) => a.bucket - b.bucket);
  return draft.fit(remaining, userMessage, renderText, expired, byId, worldProfile.time);
}

// ============================
// 状态更新调用辅助文本
// ============================

/** 实体目录：e<seq>｜类型｜名字｜别名，全部当前 active 实体（含 player），预算内从新到旧截取后按 seq 输出。 */
export function renderEntityDirectory(sessionId, budget = STATE_DIRECTORY_BUDGET) {
  const entities = listCurrentEntities(sessionId).filter((e) => e.status === 'active');
  const sortedNewFirst = [...entities].sort((a, b) => b.seq - a.seq);
  const kept = [];
  let used = 0;
  for (const e of sortedNewFirst) {
    const aliases = JSON.parse(e.aliases_json || '[]').join('、');
    const line = `e${e.seq}｜${e.type}｜${e.name}｜${aliases}`;
    const cost = countTokens(line);
    if (used + cost > budget) break;
    used += cost;
    kept.push({ seq: e.seq, line });
  }
  kept.sort((a, b) => a.seq - b.seq);
  return kept.map((k) => k.line).join('\n');
}

/** 存储的 JSON 取值是否为空：null / 空串 / 空数组 /「未知」「无」这类占位值；解析不了的原样按文本判断。 */
function isEmptyStoredValue(raw) {
  if (raw == null) return true;
  let value;
  try { value = JSON.parse(raw); } catch { value = raw; }
  return Array.isArray(value) ? value.length === 0 : isPlaceholderValue(value);
}

/** 关联角色卡的实体附上卡片简介，补档案时以卡为准 */
function cardNote(entity) {
  const description = entity.card_id ? getCharacterById(entity.card_id)?.description?.trim() : '';
  return description ? `角色卡：${description}` : null;
}

function isPerson(entity) {
  return entity.type === 'player' || entity.type === 'character';
}

/** 状态更新用的世界当前时间：故事时间未设置时按系统时间，并注明。 */
export function renderWorldTimeForUpdate(sessionId) {
  return getCurrentWorldProfile(sessionId).time || `${formatSystemWorldTime()}（故事时间未设置，暂按系统时间）`;
}

/**
 * 有空缺、本轮需要补全的实体：text 每行 e<seq>｜名字｜缺档案：key、…｜缺字段：key、…｜缺现状：位置｜角色卡：简介，
 * entityIds 供调用方把这些实体的详情一并交给 AI（未出场的实体也要按已有信息补）。
 * 不含已退场实体；与本轮相关的实体优先，其余按编号，人物与事物每轮各最多 STATE_PROFILE_FILL_PER_ROUND 个。
 */
export function renderProfileGapsForUpdate(sessionId, { worldId, priorityIds, mainCharacterEntityId } = {}) {
  const candidates = listCurrentEntities(sessionId).filter((e) => e.status === 'active');
  const ids = candidates.map((e) => e.entity_id);
  const details = getEntityDetails(sessionId, ids);
  const fieldValues = getEntityStateValues(sessionId, ids);
  const userFields = resolveWorldCharacterFields(worldId).filter((f) => f.update_mode === 'llm_auto');
  const activeKeys = activeProfileKeysFactory(worldId);
  const priority = priorityIds ?? new Set();
  const taken = { person: 0, thing: 0 };
  const gaps = candidates
    .map((entity) => {
      const { profile = {}, dynamic = {} } = details[entity.entity_id] ?? {};
      const values = fieldValues[entity.entity_id] ?? {};
      // 年龄按出生日期自动计算，不算缺
      const profileKeys = getProfileFieldDefinitions(entity.type)
        .filter((def) => def.kind !== 'age' && activeKeys(entity.type).has(def.key))
        .filter((def) => isEmptyStoredValue(profile[def.key]?.value_json))
        .map((def) => def.key);
      // 只查 NPC 角色：主角色的字段走 char_N
      const fieldKeys = entity.type === 'character' && entity.entity_id !== mainCharacterEntityId
        ? userFields.filter((field) => isEmptyStoredValue(values[field.field_key] ?? field.default_value)).map((field) => field.field_key)
        : [];
      // 玩家和角色都要有位置
      const dynamicKeys = isPerson(entity) && !dynamic[DYNAMIC_LOCATION_KEY] ? [DYNAMIC_LOCATION_KEY] : [];
      return { entity, profileKeys, fieldKeys, dynamicKeys };
    })
    .filter(({ profileKeys, fieldKeys, dynamicKeys }) => profileKeys.length + fieldKeys.length + dynamicKeys.length > 0)
    .sort((a, b) => Number(priority.has(b.entity.entity_id)) - Number(priority.has(a.entity.entity_id)) || a.entity.seq - b.entity.seq)
    // 人物（玩家 / 角色）与事物（地点 / 物品 / 势力 / 其他）各占一份名额，事物不会被角色挤掉
    .filter((gap) => {
      const kind = isPerson(gap.entity) ? 'person' : 'thing';
      taken[kind] += 1;
      return taken[kind] <= STATE_PROFILE_FILL_PER_ROUND;
    });
  return {
    entityIds: gaps.map(({ entity }) => entity.entity_id),
    text: gaps.map(({ entity, profileKeys, fieldKeys, dynamicKeys }) => [
      `e${entity.seq}｜${entity.name}`,
      profileKeys.length ? `缺档案：${profileKeys.join('、')}` : null,
      fieldKeys.length ? `缺字段：${fieldKeys.join('、')}` : null,
      dynamicKeys.length ? `缺现状：${dynamicKeys.join('、')}` : null,
      profileKeys.length ? cardNote(entity) : null,
    ].filter(Boolean).join('｜')).join('\n'),
  };
}

function formatProfileValueForModel(field, def) {
  const value = decodeProfileValue(field);
  if (def.kind === 'list') return Array.isArray(value) ? value.join('、') : String(value ?? '');
  if (def.kind === 'age') {
    if (!value) return '';
    const bits = [`${value.age}岁`];
    if (value.as_of_date) bits.push(`记于${value.as_of_date}`);
    else bits.push(`第${value.as_of_round}轮`);
    return bits.join('，');
  }
  return String(value ?? '');
}

function renderEntityDetailBlock(entity, ctx) {
  const aliases = JSON.parse(entity.aliases_json || '[]').join('、');
  const lines = [`e${entity.seq}｜${entity.type}｜${entity.name}｜${aliases}`];
  const detail = ctx.details[entity.entity_id] || { profile: {}, dynamic: {} };

  const activeKeys = ctx.activeKeysFn(entity.type);
  const profileLine = getProfileFieldDefinitions(entity.type)
    .filter((def) => activeKeys.has(def.key) && detail.profile[def.key])
    .map((def) => `${def.key}=${formatProfileValueForModel(detail.profile[def.key], def)}（${def.mutability}）`)
    .join('；');
  if (profileLine) lines.push(`档案：${profileLine}`);

  const status = buildStatusText(detail.dynamic);
  if (status) lines.push(`现状：${status}`);

  if (entity.type === 'character') {
    const fieldsText = buildFieldsText(ctx.fieldValues[entity.entity_id] || {}, ctx.userFields || []);
    if (fieldsText) lines.push(`字段：${fieldsText}`);
  }

  return lines.join('\n');
}

export function renderEntityDetailsForUpdate(sessionId, entityIds, { worldId, mainCharacterEntityId } = {}) {
  if (!entityIds || entityIds.length === 0) return '';
  const { byId, nameOf } = buildEntityIndex(sessionId);
  const targets = entityIds.map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.seq - b.seq);
  if (targets.length === 0) return '';
  const ids = targets.map((e) => e.entity_id);

  const ctx = {
    details: getEntityDetails(sessionId, ids),
    fieldValues: getEntityStateValues(sessionId, ids),
    userFields: resolveWorldCharacterFields(worldId),
    activeKeysFn: activeProfileKeysFactory(worldId),
    mainCharacterEntityId,
  };

  const blocks = targets.map((entity) => renderEntityDetailBlock(entity, ctx));

  const relations = listCurrentRelations(sessionId, ids);
  const relationLines = relations.map((r) => (
    `r${r.seq}｜${nameOf(r.subject_id)} —${r.predicate}→ ${r.object_id ? nameOf(r.object_id) : (r.object_value ?? '')}`
  ));

  return [...blocks, ...relationLines].filter(Boolean).join('\n');
}

/** 单实体档案纯文本（供制卡使用）：card_id 实体取卡片 description，其余按档案字段渲染（含穿着，不含现状/字段/关系）。 */
export function renderEntityProfileText(sessionId, entityId, { worldId } = {}) {
  const entity = listCurrentEntities(sessionId).find((e) => e.entity_id === entityId);
  if (!entity) return '';

  const details = getEntityDetails(sessionId, [entityId]);
  const detail = details[entityId] || { profile: {}, dynamic: {} };
  if (entity.type !== 'character') return buildSimpleEntityBlock(entity, detail);
  if (entity.card_id) {
    const card = getCharacterById(entity.card_id);
    return card?.description ? card.description.trim() : '';
  }

  const ctx = {
    details,
    worldDate: currentWorldDate(getCurrentWorldProfile(sessionId).time),
    activeProfileKeys: activeProfileKeysFactory(worldId),
  };
  const fragments = [];
  const state = buildCharacterState(entity, ctx, fragments, true);
  for (const { key, text } of fragments) state[key] = text;
  return finalizeCharacterBlock(state);
}
