import crypto from 'node:crypto';
import { listConditionsByEntry, replaceEntryConditions } from '../db/queries/entry-conditions.js';
import { insertPromptEntryRows, listPromptEntriesForExport } from '../db/queries/import-export.js';
import { normalizeToken } from '../db/queries/prompt-entries.js';

function normalizeActiveTurnsImport(value) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n < 0) return 1;
  return n;
}

/** 导入的 prompt 条目转成 world_prompt_entries 行（与 entries 一一对应） */
function promptEntryRows(worldId, entries, now) {
  return entries.map((entry) => ({
    id: crypto.randomUUID(),
    world_id: worldId,
    title: entry.title,
    description: entry.description ?? entry.summary ?? '',
    content: entry.content ?? '',
    keywords: entry.keywords != null ? JSON.stringify(entry.keywords) : null,
    keyword_scope: entry.keyword_scope ?? 'user,assistant',
    trigger_type: entry.trigger_type ?? 'always',
    condition_logic: entry.condition_logic === 'OR' ? 'OR' : 'AND',
    keyword_logic: entry.keyword_logic === 'AND' ? 'AND' : 'OR',
    active_turns: normalizeActiveTurnsImport(entry.active_turns),
    group_name: entry.group_name != null && String(entry.group_name).trim() ? String(entry.group_name).trim() : null,
    sort_order: entry.sort_order ?? 0,
    token: normalizeToken(entry.token, entry.trigger_type ?? 'always'),
    enabled: entry.enabled ?? 1,
    created_at: now,
    updated_at: now,
  }));
}

function serializeWorldPromptEntry(entry) {
  const { id, keywords, ...payload } = entry;
  return {
    ...payload,
    keywords: keywords ? JSON.parse(keywords) : null,
    ...(entry.trigger_type === 'state' ? { conditions: listConditionsByEntry(id) } : {}),
  };
}

export function exportPromptEntries(worldId) {
  return listPromptEntriesForExport(worldId).map(serializeWorldPromptEntry);
}

export function importPromptEntries(worldId, entries, now) {
  const rows = promptEntryRows(worldId, entries, now);
  insertPromptEntryRows(rows);

  // guard-allow(perf-shape): 导入时逐条目替换条件，只在导入世界卡时执行
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.trigger_type !== 'state' || !Array.isArray(entry.conditions) || entry.conditions.length === 0) continue;
    replaceEntryConditions(rows[i].id, entry.conditions);
  }
}
