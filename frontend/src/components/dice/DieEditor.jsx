import { useState } from 'react';
import { Button, Checkbox, IconButton, Input, SegmentedControl, Select, Textarea } from '../index.js';
import Dialog from '../ui/Dialog.jsx';
import FormGroup from '../ui/FormGroup.jsx';
import { IconTrash } from '../ui/icons.jsx';
import {
  EXPAND_LIMIT, MAX_FACES, MIN_FACES, bandChance, expandBands, facesFromDefault, findGaps, formatBand, formatChance, parseBands, parseFaceNumber,
} from '../../core/dice/diceRules.js';
import RollingDie from './RollingDie.jsx';

const TRIGGERS = [{ value: 'auto', label: '每轮自动' }, { value: 'manual', label: '手动点亮' }];
const SOURCES = [{ value: 'fixed', label: '固定' }, { value: 'persona_state', label: '跟随玩家状态' }];

let nextRowId = 0;
const toRow = ({ min, max, prompt }) => ({ id: ++nextRowId, min: String(min), max: max === null ? '' : String(max), prompt });

function BandRow({ row, error, chance, onChange, onRemove }) {
  const set = (key) => (event) => onChange({ ...row, [key]: event.target.value });
  return (
    <li className="we-die-band">
      <div className="we-die-band__range">
        <Input size="sm" inputMode="numeric" aria-label="从几点" value={row.min} onChange={set('min')} />
        <span aria-hidden="true">–</span>
        <Input size="sm" inputMode="numeric" aria-label="到几点，留空表示以上" placeholder="以上" value={row.max} onChange={set('max')} />
        <span className={error ? 'we-field-error' : 'we-die-band__chance'} role={error ? 'alert' : undefined}>{error || chance}</span>
        <IconButton size="sm" variant="danger" label="删除这一档" onClick={onRemove}><IconTrash size={16} /></IconButton>
      </div>
      <Textarea rows={2} aria-label="掷中时的提示词" placeholder="掷中时要发生什么。留空则不影响故事" value={row.prompt} onChange={set('prompt')} />
    </li>
  );
}

function TryRoll({ faces, bands }) {
  const [roll, setRoll] = useState(null);
  const current = roll?.faces === faces ? roll : null;
  const hit = current && bands.find((band) => current.value >= band.min && (band.max === null || current.value <= band.max));
  return (
    <div className="we-die-try">
      <Button type="button" variant="secondary" size="sm" disabled={!faces}
        onClick={() => setRoll((prev) => ({ faces, key: (prev?.key ?? 0) + 1, value: 1 + Math.floor(Math.random() * faces) }))}>
        试掷
      </Button>
      {current && (
        <>
          <RollingDie faces={faces} value={current.value} size={48} playKey={current.key} seed={current.key} />
          <span role="status">{current.value} 点，{hit ? `命中 ${formatBand(hit)}` : '没有命中任何区间'}</span>
        </>
      )}
      {!current && <span className="we-edit-hint">只看手感，不写进故事</span>}
    </div>
  );
}

function FacesField({ form, set, fields, field, defaultFaces, facesError }) {
  if (form.face_source === 'fixed') {
    return (
      <FormGroup label="面数" error={facesError} hint="常见骰子是 4、6、8、10、12、20 面，也可以填任意整数">
        <Input inputMode="numeric" aria-label="面数" value={form.faces} onChange={(event) => set({ faces: event.target.value })} />
      </FormGroup>
    );
  }
  const hint = defaultFaces
    ? `每次掷之前读取当时的值，小数向下取整。初始值是 ${defaultFaces} 面`
    : '每次掷之前读取当时的值，小数向下取整。现在的初始值不足 2，状态变成 2 以上才会掷';
  return (
    <FormGroup label="玩家状态" error={field ? '' : '选择一个数值类玩家状态'} hint={field ? hint : undefined}>
      <Select value={form.field_id ?? ''} onChange={(id) => set({ field_id: id })}
        options={fields.map((item) => ({ value: item.id, label: item.label }))} />
    </FormGroup>
  );
}

/** die：已有骰子或预设；fields：本世界数值类玩家状态，initial_value 是当前玩家的初始值（没设置时为字段默认值）。 */
export default function DieEditor({ die, fields, notice, onSave, onClose }) {
  const [form, setForm] = useState(() => ({ ...die, enabled: Boolean(die.enabled ?? true), faces: String(die.faces) }));
  const [rows, setRows] = useState(() => die.bands.map(toRow));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const fixed = form.face_source === 'fixed';
  const field = fields.find((item) => item.id === form.field_id);
  const fixedFaces = parseFaceNumber(form.faces, MIN_FACES);
  const facesError = fixedFaces ? '' : `填 ${MIN_FACES} 到 ${MAX_FACES} 之间的整数`;
  const defaultFaces = field ? facesFromDefault(field.initial_value) : null;
  const faces = fixed ? fixedFaces || null : defaultFaces;
  const { bands, errors } = parseBands(rows);
  const gaps = faces ? findGaps(bands, faces) : [];
  const invalid = !form.name.trim() || errors.some(Boolean) || (fixed ? Boolean(facesError) : !field);

  function chanceOf(row) {
    if (!faces) return '';
    const { bands: [band] } = parseBands([row]);
    return band ? formatChance(bandChance(band, faces)) : '';
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (invalid || saving) return;
    setSaving(true);
    setSaveError('');
    try {
      await onSave({
        name: form.name.trim(),
        enabled: form.enabled,
        trigger_mode: form.trigger_mode,
        face_source: form.face_source,
        faces: fixedFaces || 20,
        field_id: fixed ? null : form.field_id,
        bands,
      });
    } catch (err) {
      setSaveError(err.message || '保存失败，请重试');
      setSaving(false);
    }
  }

  return (
    <Dialog
      size="lg"
      title={die.id ? '编辑骰子' : '新建骰子'}
      busy={saving}
      onClose={onClose}
      onSubmit={handleSubmit}
      footerStart={<TryRoll faces={faces} bands={bands} />}
      footer={<>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={invalid || saving}>{saving ? '正在保存…' : '保存'}</Button>
      </>}
      bodyClassName="we-edit-form-stack"
    >
      {notice && <p className="we-edit-hint">{notice}</p>}
      {saveError && <p role="alert" className="we-field-error">{saveError}</p>}
      <FormGroup label="名称" required>
        <Input value={form.name} maxLength={200} aria-label="名称" onChange={(event) => set({ name: event.target.value })} />
      </FormGroup>
      <FormGroup label="什么时候掷" hint={form.trigger_mode === 'auto' ? '玩家每次发送都会掷' : '在输入框旁点亮后，只对下一次发送有效'}>
        <SegmentedControl label="什么时候掷" options={TRIGGERS} value={form.trigger_mode} onChange={(value) => set({ trigger_mode: value })} />
      </FormGroup>
      <FormGroup label="面数来源" hint={fields.length === 0 ? '这个世界还没有数值类玩家状态，可以先在「状态模板」里添加' : undefined}>
        <SegmentedControl label="面数来源" options={SOURCES} value={form.face_source} onChange={(value) => set({ face_source: value })} />
      </FormGroup>
      <FacesField form={form} set={set} fields={fields} field={field} defaultFaces={defaultFaces} facesError={facesError} />
      <FormGroup label="掷中后发生什么" hint="提示词里可以写 {{点数}}、{{面数}}、{{user}}、{{char}}、{{world}}">
        <ul className="we-die-bands">
          {rows.map((row, index) => (
            <BandRow key={row.id} row={row} error={errors[index]} chance={chanceOf(row)}
              onChange={(next) => setRows((prev) => prev.map((item) => (item.id === row.id ? next : item)))}
              onRemove={() => setRows((prev) => prev.filter((item) => item.id !== row.id))} />
          ))}
        </ul>
        {gaps.length > 0 && <p className="we-edit-hint">掷到 {gaps.slice(0, 6).map(formatBand).join('、')}{gaps.length > 6 ? ' 等点数' : ''} 时，不影响故事。</p>}
        <div className="we-die-actions">
          <Button type="button" variant="secondary" size="sm" onClick={() => setRows((prev) => [...prev, { id: ++nextRowId, min: '', max: '', prompt: '' }])}>
            + 加一档
          </Button>
          {faces && faces <= EXPAND_LIMIT && (
            <Button type="button" variant="text" size="sm" disabled={errors.some(Boolean)} onClick={() => setRows(expandBands(bands, faces).map((row) => ({ ...row, id: ++nextRowId })))}>
              展开成每点一行
            </Button>
          )}
        </div>
      </FormGroup>
      <Checkbox checked={form.enabled} onChange={(value) => set({ enabled: value })}>启用</Checkbox>
    </Dialog>
  );
}
