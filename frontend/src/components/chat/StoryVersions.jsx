import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { forkStory, listStoryVersions, switchStoryVersion } from '../../core/api/story-versions.js';
import useStore from '../../core/state/index.js';
import { parseStreamingBlocks } from '../../core/utils/think-blocks.js';
import Button from '../ui/Button.jsx';
import Dialog from '../ui/Dialog.jsx';
import Input from '../ui/Input.jsx';
import { IconBranch } from '../ui/icons.jsx';

const VersionsContext = createContext(null);

// 版本共用会话 ID。重挂整页，让消息、章节、记忆和两侧面板一起读取新版本。
export function VersionedStoryPage({ page: Page }) {
  const [revision, setRevision] = useState(0);
  function reloadStory({ sessionId, worldId }) {
    if (worldId) useStore.getState().setCurrentWritingSessionId(sessionId);
    setRevision((value) => value + 1);
  }
  return <Page key={revision} reloadStory={reloadStory} />;
}

export function StoryVersions({ sessionId, worldId, disabled, reloadStory, children }) {
  const [dialog, setDialog] = useState(null);
  const controls = useMemo(() => sessionId ? {
    disabled, open: (message = null) => setDialog({ sessionId, worldId, message }),
  } : null, [disabled, sessionId, worldId]);
  const active = dialog && dialog.sessionId === sessionId && dialog.worldId === worldId;
  return (
    <VersionsContext.Provider value={controls}>
      {children}
      {active && (
        <VersionDialog
          session={dialog}
          disabled={disabled}
          onClose={() => setDialog(null)}
          onChanged={() => reloadStory(dialog)}
        />
      )}
    </VersionsContext.Provider>
  );
}

export function StoryVersionsButton() {
  const versions = useContext(VersionsContext);
  if (!versions) return null;
  return (
    <Button type="button" variant="text" size="sm" className="mr-auto" aria-haspopup="dialog"
      disabled={versions.disabled} onClick={() => versions.open()}>
      <IconBranch size={16} />故事版本
    </Button>
  );
}

export function BranchButton({ message, displayContent }) {
  const versions = useContext(VersionsContext);
  if (!versions || !message.id || String(message.id).startsWith('__')) return null;
  return (
    <Button type="button" variant="text" size="sm" aria-label="从这条消息创建分支" aria-haspopup="dialog"
      disabled={versions.disabled} onClick={() => versions.open({ id: message.id, content: displayContent })}>
      <IconBranch size={16} />分支
    </Button>
  );
}

function VersionDialog({ session, onClose, onChanged, disabled }) {
  const { message } = session;
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function change(versionId) {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      if (message) await forkStory(session, message.id, label);
      else await switchStoryVersion(session, versionId);
      onChanged();
    } catch (err) {
      setError(err.message || '操作失败，请重试');
      setBusy(false);
    }
  }

  const blocked = disabled || busy;
  return (
    <Dialog
      title={message ? '从这里创建分支' : '故事版本'}
      description={message
        ? '新分支会保留这条消息和之前的内容。当前版本会完整保存，随时可以切回来。'
        : '切换时会自动保存当前进度。每个版本都能独立续写。'}
      busy={busy}
      onClose={onClose}
      onSubmit={message ? (event) => { event.preventDefault(); change(); } : undefined}
      footer={message && <>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={blocked}>{busy ? '正在创建…' : '创建并切换'}</Button>
      </>}
      bodyClassName="we-type-ui"
    >
      {error && <p role="alert" className="we-field-error">{error}</p>}
      {busy && !message && <p role="status">正在切换版本…</p>}
      {message ? (
        <>
          <blockquote className="line-clamp-3 mb-4 [overflow-wrap:anywhere] text-[var(--we-color-text-secondary)]">
            {parseStreamingBlocks(message.content || '', { isStreaming: true })
              .filter(block => block.type === 'text').map(block => block.content).join('') || '附件或无可见正文'}
          </blockquote>
          <label className="grid gap-2">
            当前版本名称（选填）
            <Input value={label} disabled={busy} maxLength={60} placeholder="留空自动命名" onChange={(event) => setLabel(event.target.value)} />
          </label>
        </>
      ) : (
        <VersionList session={session} disabled={blocked} onSwitch={change} />
      )}
    </Dialog>
  );
}

function VersionList({ session, disabled, onSwitch }) {
  const [versions, setVersions] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    listStoryVersions(session).then((items) => {
      if (!stale) setVersions(items);
    }).catch((err) => {
      if (!stale) setError(err.message || '加载故事版本失败');
    });
    return () => { stale = true; };
  }, [session, attempt]);

  if (error) return (
    <div role="alert" className="flex items-center gap-3">
      <span className="we-field-error">{error}</span>
      <Button size="sm" variant="secondary" onClick={() => { setError(''); setAttempt(attempt + 1); }}>重试</Button>
    </div>
  );
  if (!versions) return <p role="status">正在加载版本…</p>;
  if (!versions.length) return <p role="status">还没有其他版本。可以在消息下方点「分支」，也可以在这里找回重新生成或编辑前的版本。</p>;
  return (
    <ul className="divide-y divide-[var(--we-color-border-subtle)]" aria-label="其他版本">
      {versions.map(({ id, label, preview, createdAt, messageCount }) => {
        const time = new Date(createdAt).toLocaleString('zh-CN');
        return (
          <li key={id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <strong>{label}</strong>
              <p className="we-type-caption text-[var(--we-color-text-secondary)]">{time} · {messageCount} 条消息</p>
              {preview && <p className="line-clamp-2 mt-1">{preview}</p>}
            </div>
            <Button variant="secondary" size="sm" aria-label={`切换到${label}，${time}`} disabled={disabled} onClick={() => onSwitch(id)}>切换</Button>
          </li>
        );
      })}
    </ul>
  );
}
