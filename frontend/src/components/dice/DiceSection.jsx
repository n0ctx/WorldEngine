import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Badge, Button, Card, ConfirmModal, EmptyState, IconButton, SectionTitle, Skeleton, SortableList, ToggleSwitch } from '../index.js';
import DragHandle from '../ui/DragHandle.jsx';
import { IconPencil, IconTrash } from '../ui/icons.jsx';
import { createDie, deleteDie, reorderDice, updateDie } from '../../core/api/dice.js';
import { listPersonaStateFields } from '../../core/api/persona-state-fields.js';
import { getPersonaStateValues } from '../../core/api/persona-state-values.js';
import { useDiceStore } from '../../core/state/dice.js';
import { PROMPT_WARN_CHARS, checkPreset, eventPreset, maxPromptChars } from '../../core/dice/diceRules.js';
import { log } from '../../core/utils/logger.js';
import DieEditor from './DieEditor.jsx';

const REFRESH_EVENTS = ['we:world-updated', 'we:persona-updated'];

function facesBadge(die) {
  if (die.face_source === 'fixed') return <Badge>{die.faces} 面</Badge>;
  if (!die.field_id) return <Badge tone="danger">绑定的状态已删除</Badge>;
  if (die.field_type !== 'number') return <Badge tone="danger">「{die.field_label}」已不是数值</Badge>;
  return <Badge tone="info">面数随「{die.field_label}」</Badge>;
}

function DieRow({ die, dragHandleProps, onToggle, onEdit, onDelete }) {
  return (
    <Card variant="outlined" density="compact" className="we-die-row">
      <span className="we-die-row__handle" aria-hidden="true" {...dragHandleProps}><DragHandle /></span>
      <span className="we-die-row__name">{die.name}</span>
      <Badge tone="accent">{die.trigger_mode === 'auto' ? '每轮自动' : '手动'}</Badge>
      {facesBadge(die)}
      <Badge>{die.bands.length} 档</Badge>
      <span className="we-die-row__actions">
        <ToggleSwitch size="sm" checked={Boolean(die.enabled)} onChange={onToggle} label={`启用${die.name}`} />
        <IconButton size="sm" label={`编辑${die.name}`} onClick={onEdit}><IconPencil size={16} /></IconButton>
        <IconButton size="sm" variant="danger" label={`删除${die.name}`} onClick={onDelete}><IconTrash size={16} /></IconButton>
      </span>
    </Card>
  );
}

/** 世界编辑页「骰子」页签：改动即时生效。 */
export default function DiceSection({ worldId }) {
  const dice = useDiceStore((state) => state.diceByWorld[worldId]);
  const load = useDiceStore((state) => state.load);
  const [fields, setFields] = useState([]);
  const [error, setError] = useState('');
  const [ordering, setOrdering] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const reload = useCallback(async () => {
    try {
      const [items, values] = await Promise.all([listPersonaStateFields(worldId), getPersonaStateValues(worldId), load(worldId)]);
      const initial = new Map(values.map((value) => [value.field_key, value.default_value_json]));
      setFields(items.filter((field) => field.type === 'number')
        .map((field) => ({ ...field, initial_value: initial.get(field.field_key) ?? field.default_value })));
      setError('');
    } catch (err) {
      setError(err.message || '加载骰子失败');
    }
  }, [load, worldId]);
  useEffect(() => {
    const timer = setTimeout(() => void reload(), 0);
    // 写卡助手改了骰子、字段或玩家初始值后重新读取
    for (const name of REFRESH_EVENTS) window.addEventListener(name, reload);
    return () => {
      clearTimeout(timer);
      for (const name of REFRESH_EVENTS) window.removeEventListener(name, reload);
    };
  }, [reload]);

  async function change(action, failed) {
    try {
      await action();
    } catch (err) {
      log.error('dice.change_failed', err, { toast: err.message || failed });
    }
    await reload();
  }

  async function handleSave(data) {
    if (editing.die.id) await updateDie(editing.die.id, data);
    else await createDie(worldId, data);
    setEditing(null);
    await reload();
  }

  function addCheck() {
    const field = fields[0];
    setEditing({
      die: checkPreset(field?.id),
      notice: field ? undefined : '这个世界还没有数值类玩家状态，先用固定的 20 面。',
    });
  }

  const chars = maxPromptChars(dice ?? []);
  return (
    <div className="we-dice-section">
      <p className="we-edit-hint">这一页的修改即时生效，不用点保存。点数由程序随机掷出，模型只负责写出后果。</p>
      <SectionTitle level="eyebrow" actions={<>
        <Button size="sm" onClick={() => setEditing({ die: eventPreset() })}>+ 随机事件</Button>
        <Button size="sm" onClick={addCheck}>+ 能力判定</Button>
      </>}>骰子</SectionTitle>
      {error && <p role="alert" className="we-field-error">{error} <Button size="sm" variant="secondary" onClick={reload}>重试</Button></p>}
      {!dice && !error && <Skeleton />}
      {dice?.length === 0 && (
        <EmptyState size="sm" title="还没有骰子" hint="随机事件每轮自动掷，偶尔带来意外；能力判定由玩家点亮，决定一次行动的成败。" />
      )}
      {dice?.length > 0 && (
        <SortableList
          useHandle
          items={ordering ?? dice}
          onReorder={setOrdering}
          onReorderEnd={(items) => change(() => reorderDice(worldId, items.map((die) => die.id)), '排序失败').then(() => setOrdering(null))}
          className="we-dice-list"
          renderItem={(die, dragHandleProps) => (
            <DieRow
              die={die}
              dragHandleProps={dragHandleProps}
              onToggle={(enabled) => change(() => updateDie(die.id, { enabled }), '保存失败')}
              onEdit={() => setEditing({ die })}
              onDelete={() => setDeleting(die)}
            />
          )}
        />
      )}
      {chars > PROMPT_WARN_CHARS && <p className="we-edit-hint">启用的骰子一轮最多会注入约 {chars} 字，会占用上下文。</p>}
      <AnimatePresence>
        {editing && (
          <DieEditor key="editor" die={editing.die} notice={editing.notice} fields={fields} onSave={handleSave} onClose={() => setEditing(null)} />
        )}
        {deleting && (
          <ConfirmModal
            key="delete"
            title={`删除「${deleting.name}」？`}
            message="已经掷出的记录会保留。骰子本身无法恢复。"
            confirmText="删除"
            danger
            onConfirm={async () => { await change(() => deleteDie(deleting.id), '删除失败'); setDeleting(null); }}
            onClose={() => setDeleting(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
