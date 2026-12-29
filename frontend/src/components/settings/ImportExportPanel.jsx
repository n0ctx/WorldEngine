import { useState, useRef } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useAppModeStore } from '../../core/state/appMode';
import { ImportOutcomeUnknown, downloadGlobalSettings, importGlobalSettings, downloadMigration, importMigration, readJsonFile } from '../../core/api/import-export';
import { refreshCustomCss } from '../../core/api/custom-css-snippets';
import { invalidateCache, loadRules } from '../../core/utils/regex-runner';
import Button from '../ui/Button';
import SectionTitle from '../ui/SectionTitle';
import ConfirmModal from '../ui/ConfirmModal';
import { SETTINGS_MODE } from '../../core/constants/settings';

function importError(error, scope) {
  const text = error instanceof ImportOutcomeUnknown
    ? `无法确认导入结果。请重新连接并刷新页面，检查${scope}。确认未导入后再试。`
    : `导入失败：${error.message}`;
  return { type: 'err', text };
}

function migrationSummary({ worlds, global_settings: settings }) {
  const groups = [settings?.chat && '对话', settings?.writing && '写作'].filter(Boolean);
  const scope = groups.length ? `已覆盖${groups.join('与')}全局设置` : '未覆盖全局设置';
  return `迁移导入成功，${scope}，共创建 ${worlds?.length ?? 0} 个世界`;
}

async function exportMigrationMessage() {
  try {
    const warning = await downloadMigration();
    return warning
      ? { type: 'err', text: `已下载迁移包，但${warning}` }
      : { type: 'ok', text: '迁移包导出成功' };
  } catch (e) {
    return { type: 'err', text: `导出失败：${e.message}` };
  }
}

function settingsFileMode(data) {
  if (data?.format !== 'worldengine-global-settings-v1') {
    throw new Error('请选择全局设置文件（.weglobal.json）');
  }
  // 旧版文件没有 mode，服务端将其作为对话设置导入。
  const { mode = SETTINGS_MODE.CHAT } = data;
  if (mode !== SETTINGS_MODE.CHAT && mode !== SETTINGS_MODE.WRITING) {
    throw new Error('无法识别文件中的设置模式');
  }
  return mode;
}

export default function ImportExportPanel({ settingsMode, onImportSuccess }) {
  const fileInputRef = useRef(null);
  const migrationInputRef = useRef(null);
  const mode = settingsMode ?? SETTINGS_MODE.CHAT;
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [migrationExporting, setMigrationExporting] = useState(false);
  const [migrationImporting, setMigrationImporting] = useState(false);
  const [message, setMessage] = useState(null);
  const [migrationMessage, setMigrationMessage] = useState(null);
  const [pendingImport, setPendingImport] = useState(null);
  const [prevMode, setPrevMode] = useState(mode);
  const appMode = useAppModeStore((s) => s.appMode);

  if (prevMode !== mode) {
    setPrevMode(mode);
    setMessage(null);
    if (pendingImport?.kind === 'settings') setPendingImport(null);
  }

  async function finishImport(showMessage, text) {
    try {
      invalidateCache();
      await Promise.all([refreshCustomCss(appMode, { throwOnError: true }), loadRules(appMode, { throwOnError: true }), onImportSuccess?.()]);
    } catch {
      text += '。页面未能更新，请刷新页面，无需重复导入。';
    }
    showMessage({ type: 'ok', text });
  }

  async function handleExport() {
    setExporting(true);
    setMessage(null);
    try {
      await downloadGlobalSettings(mode);
      setMessage({ type: 'ok', text: '导出成功' });
    } catch (e) {
      setMessage({ type: 'err', text: `导出失败：${e.message}` });
    } finally {
      setExporting(false);
    }
  }

  async function handleFileChange(e) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setImporting(true);
    setMessage(null);
    try {
      const data = await readJsonFile(file);
      // 输入框随模式切换而替换，忽略切换前尚未读完的文件。
      if (input !== fileInputRef.current) return;
      const fileMode = settingsFileMode(data);
      if (fileMode !== mode) {
        const target = fileMode === SETTINGS_MODE.WRITING ? '写作' : '对话';
        setMessage({ type: 'err', text: `请切换到${target}模式后再导入此文件。` });
        return;
      }
      setPendingImport({ kind: 'settings', file, data });
    } catch (e) {
      if (input === fileInputRef.current) setMessage({ type: 'err', text: `导入失败：${e.message}` });
    } finally {
      setImporting(false);
    }
  }

  async function importSettings(data) {
    setImporting(true);
    try {
      await importGlobalSettings(data);
      await finishImport(setMessage, `导入成功，已覆盖${modeLabel}全局设置`);
    } catch (e) {
      setMessage(importError(e, `${modeLabel}全局设置`));
    } finally {
      setImporting(false);
    }
  }

  async function handleMigrationExport() {
    setMigrationExporting(true);
    setMigrationMessage(null);
    setMigrationMessage(await exportMigrationMessage());
    setMigrationExporting(false);
  }

  function handleMigrationFileChange(e) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (file) setPendingImport({ kind: 'migration', file });
  }

  async function importMigrationFile(file) {
    setMigrationImporting(true);
    setMigrationMessage(null);
    try {
      const data = await readJsonFile(file);
      const result = await importMigration(data);
      await finishImport(setMigrationMessage, migrationSummary(result));
    } catch (e) {
      setMigrationMessage(importError(e, '全局设置和世界列表'));
    } finally {
      setMigrationImporting(false);
    }
  }

  const modeLabel = mode === SETTINGS_MODE.WRITING ? '写作' : '对话';

  return (
    <div>
      <SectionTitle level="section" rule="under" as="h2">导入导出</SectionTitle>

      <div className="we-settings-field-group">
        <p className="we-settings-body-copy">
          当前操作范围：<strong>{modeLabel}</strong>。导出内容包括该模式的全局提示词、自定义 CSS、全局正则规则；其中写作模式额外包含 `writing.llm` 模型配置。不含 API Key 与其余功能配置。
          <br />
          导入为<strong>覆盖</strong>模式，仅清空并写入<strong>{modeLabel}</strong>的数据，不影响另一空间。
        </p>

        <div className="we-settings-button-row">
          <Button onClick={handleExport} disabled={exporting}>
            {exporting ? '导出中…' : `导出${modeLabel}设置`}
          </Button>
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={importing}>
            {importing ? '导入中…' : '导入设置文件'}
          </Button>
          <input
            key={mode}
            ref={fileInputRef}
            type="file"
            accept=".json,.weglobal.json"
            className="hidden"
            onChange={handleFileChange}
          />
        </div>

        {message && (
          <p className={[
            'we-settings-message',
            message.type === 'ok' ? 'we-settings-message--ok' : 'we-settings-message--error',
          ].join(' ')}
          >
            {message.text}
          </p>
        )}
      </div>

      <div className="we-settings-field-group">
        <SectionTitle level="group" as="h3">设置与世界卡迁移</SectionTitle>
        <p className="we-settings-body-copy">
          迁移包包含对话与写作两套全局设置及全部世界卡，不含对话或写作的故事线历史，也不含 API Key。
          <br />
          导入会覆盖包中对应模式的全局设置，并为包中的每张世界卡新建一个世界。重复导入会创建重复的世界。
        </p>

        <div className="we-settings-button-row">
          <Button onClick={handleMigrationExport} disabled={migrationExporting}>
            {migrationExporting ? '导出中…' : '导出迁移包'}
          </Button>
          <Button variant="secondary" onClick={() => migrationInputRef.current?.click()} disabled={migrationImporting}>
            {migrationImporting ? '导入中…' : '导入迁移包'}
          </Button>
          <input
            ref={migrationInputRef}
            type="file"
            accept=".json,.wemigration.json"
            className="hidden"
            onChange={handleMigrationFileChange}
          />
        </div>

        {migrationMessage && (
          <p className={[
            'we-settings-message',
            migrationMessage.type === 'ok' ? 'we-settings-message--ok' : 'we-settings-message--error',
          ].join(' ')}
          >
            {migrationMessage.text}
          </p>
        )}
      </div>

      <AnimatePresence key={mode}>
        {pendingImport && (
          <ConfirmModal
            title={pendingImport.kind === 'settings' ? `覆盖${modeLabel}全局设置？` : '导入迁移包？'}
            message={pendingImport.kind === 'settings'
              ? `将用「${pendingImport.file.name}」覆盖当前${modeLabel}模式的全局提示词、自定义 CSS 与正则规则，此操作无法撤销。`
              : `将用「${pendingImport.file.name}」中的设置覆盖对应模式的全局设置，并新建其中的全部世界，此操作无法撤销。`}
            confirmText="确认导入"
            danger
            onConfirm={async () => {
              const { kind, file, data } = pendingImport;
              setPendingImport(null);
              if (kind === 'settings') await importSettings(data);
              else await importMigrationFile(file);
            }}
            onClose={() => setPendingImport(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
