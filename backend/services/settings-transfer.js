import crypto from 'node:crypto';
import { REGEX_SCOPES } from '../../shared/regex-scopes.mjs';
import { exportGlobalConfig } from './import-config-patch.js';
import { EXPORT_FORMAT_GLOBAL_SETTINGS } from './import-export-constants.js';
import {
  insertRegexRuleRows, listGlobalCssSnippetsForExport, listRegexRulesForExport, replaceGlobalSettingsRows,
} from '../db/queries/import-export.js';

// 世界规则和全局规则在运行时混排。拆到不同分区前记下先后，不携带原库的世界 ID。
export function exportMigrationRules() {
  const globals = { chat: [], writing: [] };
  const worlds = new Map();
  for (const { world_id: worldId, ...rule } of listRegexRulesForExport()) {
    if (worldId == null) {
      if (rule.mode === 'chat' || rule.mode === 'writing') globals[rule.mode].push(rule);
    } else {
      if (!worlds.has(worldId)) worlds.set(worldId, []);
      // 旧库的世界规则可有 all 等历史标记，运行时一律跨模式生效。
      if (rule.mode !== 'writing') rule.mode = 'chat';
      worlds.get(worldId).push(rule);
    }
  }
  return { globals, worlds };
}

export function exportGlobalSettings(mode = 'chat', regexRules = listRegexRulesForExport(mode)) {
  const portableConfig = exportGlobalConfig(mode);

  const cssSnippets = listGlobalCssSnippetsForExport(mode);

  return {
    format: EXPORT_FORMAT_GLOBAL_SETTINGS,
    mode,
    exported_at: new Date().toISOString(),
    custom_css_snippets: cssSnippets,
    regex_rules: regexRules,
    ...portableConfig,
  };
}

function globalCssSnippetRows(data, mode, now) {
  return settingsItems(data.custom_css_snippets, mode).map((snippet) => ({
    id: crypto.randomUUID(),
    name: snippet.name ?? '',
    content: snippet.content ?? '',
    enabled: snippet.enabled ? 1 : 0,
    mode,
    sort_order: snippet.sort_order ?? 0,
    created_at: now,
    updated_at: now,
  }));
}

// 旧包可以缺少列表或模式，显式空值、跨区资源不能作为覆盖指令。
function settingsItems(items = [], mode) {
  if (!Array.isArray(items) || items.some((item) => !item || typeof item !== 'object' || Array.isArray(item)
    || item.world_id != null
    || (item.mode !== undefined && !['chat', 'writing'].includes(item.mode))
    || (mode && item.mode && mode !== item.mode))) {
    throw new Error('全局设置文件格式不正确');
  }
  return items;
}

function regexRuleRows(data, { mode, worldId }, now) {
  return settingsItems(data.regex_rules, mode)
    .filter((rule) => !rule.scope || REGEX_SCOPES.includes(rule.scope))
    .map((rule) => ({
      id: crypto.randomUUID(),
      name: rule.name ?? '',
      pattern: rule.pattern ?? '',
      replacement: rule.replacement ?? '',
      flags: rule.flags ?? 'g',
      scope: rule.scope ?? 'display_only',
      world_id: worldId ?? null,
      mode: mode ?? rule.mode ?? 'chat',
      enabled: rule.enabled ? 1 : 0,
      sort_order: rule.sort_order ?? 0,
      sort_tie: Number.isSafeInteger(rule.sort_tie) ? rule.sort_tie : null,
      created_at: Number.isSafeInteger(rule.created_at) ? rule.created_at : now,
      updated_at: now,
    }));
}

// ─── 导入全局设置 ─────────────────────────────────────────────────────────────

export function replaceGlobalSettings(data, { queueSettings }) {
  if (data?.format !== EXPORT_FORMAT_GLOBAL_SETTINGS || ![undefined, 'chat', 'writing'].includes(data.mode)
    || (data.mode !== 'writing' && data.writing !== undefined && data.config === undefined)) {
    throw new Error('全局设置文件格式不正确');
  }

  // 兼容旧格式（无 mode 字段）：默认按 chat 处理
  const mode = data.mode ?? 'chat';
  const now = Date.now();
  const rules = regexRuleRows(data, { mode }, now);
  replaceGlobalSettingsRows(mode, globalCssSnippetRows(data, mode, now), rules);
  queueSettings(data, mode);
  return { ok: true, mode };
}

/** 仅迁移包恢复世界专属规则；普通分享卡不导出或启用这些本机设置。 */
export function importWorldRules(worldCards, worlds) {
  const now = Date.now();
  insertRegexRuleRows(worlds.flatMap((world, index) =>
    regexRuleRows(worldCards[index], { worldId: world.id }, now)));
}
