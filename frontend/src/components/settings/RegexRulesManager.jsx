import { useState, useCallback } from 'react';
import { useSettingsList } from './useSettingsList.js';
import { AnimatePresence } from 'framer-motion';
import { IconPencil } from '../ui/icons.jsx';
import { Button, Card, EmptyState, IconButton, SectionTitle, Skeleton, SortableList, ToggleSwitch } from '../index.js';
import {
  listRegexRules,
  createRegexRule,
  updateRegexRule,
  deleteRegexRule,
  reorderRegexRules,
} from '../../core/api/regex-rules.js';
import { getWorlds } from '../../core/api/worlds.js';
import DragHandle from '../ui/DragHandle.jsx';
import RegexRuleEditor from './RegexRuleEditor.jsx';
import DeleteButton from '../motion/DeleteButton.jsx';
import { SETTINGS_MODE } from '../../core/constants/settings';
import { log } from '../../core/utils/logger.js';
import {
  REGEX_SCOPES as SCOPE_ORDER,
  REGEX_SCOPE_LABELS as SCOPE_LABELS,
  REGEX_SCOPE_HINTS as SCOPE_HINTS,
} from '../../../../shared/regex-scopes.mjs';

export default function RegexRulesManager({ settingsMode = SETTINGS_MODE.CHAT }) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const read = useCallback(() => Promise.all([listRegexRules({ mode: settingsMode }), getWorlds()]), [settingsMode]);
  const { data: [rules, worlds], setData, loading, notifySaved } = useSettingsList('we:regex-updated', read, [[], []]);

  function openCreate() { setEditingRule(null); setEditorOpen(true); }
  function openEdit(rule) { setEditingRule(rule); setEditorOpen(true); }

  async function handleSave(form) {
    if (editingRule) {
      await updateRegexRule(editingRule.id, form);
    } else {
      await createRegexRule(form);
    }
    setEditorOpen(false);
    notifySaved();
  }

  async function handleDelete(rule) {
    try {
      await deleteRegexRule(rule.id);
      notifySaved();
    } catch (e) {
      log.error('regex.rules.delete_failed', e, { toast: '删除失败：' + (e?.message || '未知错误') });
    }
  }

  async function handleToggleEnabled(rule) {
    await updateRegexRule(rule.id, { enabled: rule.enabled ? 0 : 1 });
    notifySaved();
  }

  function handleReorderForScope(scope, newScopeItems) {
    setData(([prev, names]) => [
      SCOPE_ORDER.flatMap(s => s === scope ? newScopeItems : prev.filter(r => r.scope === s)),
      names,
    ]);
  }

  async function handleReorderEndForScope(scope, finalItems) {
    const items = finalItems.map((r, i) => ({ id: r.id, sort_order: i }));
    await reorderRegexRules(items);
    notifySaved();
  }

  function getWorldName(worldId) {
    if (!worldId) return '全局';
    return worlds.find((w) => w.id === worldId)?.name ?? '未知世界';
  }

  if (loading) {
    return <Skeleton />;
  }

  const rulesByScope = SCOPE_ORDER.reduce((acc, scope) => {
    acc[scope] = rules.filter((r) => r.scope === scope);
    return acc;
  }, {});

  return (
    <div className="we-regex-manager">
      <div className="we-regex-manager-head">
        <span className="we-regex-manager-note">
          按 scope 分组，同组内按顺序链式执行
        </span>
        <Button variant="secondary" size="sm" onClick={openCreate}>+ 新建规则</Button>
      </div>

      {SCOPE_ORDER.map((scope) => (
        <div key={scope}>
          <div className="we-regex-scope-head">
            <SectionTitle level="eyebrow" as="span" className="we-regex-scope-title">
              {SCOPE_LABELS[scope]}
            </SectionTitle>
            <span className="we-regex-scope-hint">
              — {SCOPE_HINTS[scope]}
            </span>
          </div>

          {rulesByScope[scope].length === 0 ? (
            <EmptyState size="sm" title="暂无规则" />
          ) : (
            <SortableList
              items={rulesByScope[scope]}
              onReorder={(newItems) => handleReorderForScope(scope, newItems)}
              onReorderEnd={(finalItems) => handleReorderEndForScope(scope, finalItems)}
              renderItem={(rule) => (
                <RuleRow
                  rule={rule}
                  worldName={getWorldName(rule.world_id)}
                  onEdit={() => openEdit(rule)}
                  onToggle={() => handleToggleEnabled(rule)}
                  onDelete={() => handleDelete(rule)}
                />
              )}
              className="we-regex-rule-list"
            />
          )}
        </div>
      ))}

      <AnimatePresence>
        {editorOpen && (
          <RegexRuleEditor
            rule={editingRule}
            worlds={worlds}
            settingsMode={settingsMode}
            onSave={handleSave}
            onClose={() => setEditorOpen(false)}
          />
        )}
      </AnimatePresence>

    </div>
  );
}

function RuleRow({ rule, worldName, onEdit, onToggle, onDelete }) {
  return (
    <Card variant="outlined" density="compact" className="we-regex-rule-row">
      <span className="we-regex-rule-drag"><DragHandle /></span>

      <div className="we-regex-rule-main">
        <span className={`we-regex-rule-name${rule.enabled ? '' : ' we-regex-rule-name--disabled'}`}>
          {rule.name}
        </span>
        {worldName !== '全局' && (
          <span className="we-regex-rule-world">
            {worldName}
          </span>
        )}
        <span className="we-regex-rule-pattern">
          /{rule.pattern}/{rule.flags}
        </span>
      </div>

      <div className="we-regex-rule-actions">
        <ToggleSwitch size="sm" checked={!!rule.enabled} onChange={onToggle} label="启用规则" />
        <IconButton size="sm" label="编辑正则规则" title="编辑" onClick={onEdit}>
          <IconPencil size={16} />
        </IconButton>
        <DeleteButton label={`删除正则规则「${rule.name}」`} onConfirm={onDelete} />
      </div>
    </Card>
  );
}
