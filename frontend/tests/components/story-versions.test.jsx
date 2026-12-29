import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BranchButton, StoryVersions, VersionedStoryPage } from '../../src/components/chat/StoryVersions.jsx';
import InputBoxToolbar from '../../src/components/chat/InputBoxToolbar.jsx';
import useStore from '../../src/core/state/index.js';

const version = { id: 'v1', label: '重新生成前', preview: '她向左走。', createdAt: 1700000000000, messageCount: 5 };

function setup({ worldId, disabled } = {}) {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  function Page({ reloadStory }) {
    return (
      <StoryVersions sessionId="s1" worldId={worldId} disabled={disabled} reloadStory={reloadStory}>
        <BranchButton message={{ id: 'm1', content: '替换前' }} displayContent="<think>不展示</think>在路口<think>未结束" />
        <InputBoxToolbar />
      </StoryVersions>
    );
  }
  render(<VersionedStoryPage page={Page} />);
  const branch = screen.getByRole('button', { name: '从这条消息创建分支' });
  const list = screen.getByRole('button', { name: '故事版本' });
  return { fetch, branch, list };
}

afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState({ currentWritingSessionId: null });
});

describe.each([
  [undefined, '/api/sessions/s1'],
  ['w1', '/api/worlds/w1/writing-sessions/s1'],
])('故事版本 %s', (worldId, base) => {
  it('手动分支，不预取版本，保存原版本名称，成功才重挂页面', async () => {
    const { fetch, branch } = setup({ worldId });
    fireEvent.click(branch);
    expect(screen.getByText('在路口')).toBeInTheDocument();
    expect(screen.queryByText(/不展示|未结束|替换前/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/当前版本名称/), { target: { value: '  向左  ' } });
    fetch.mockResolvedValueOnce(Response.json({ error: '正在生成' }, { status: 409 }));
    fireEvent.click(screen.getByText('创建并切换'));
    expect(await screen.findByRole('alert')).toHaveTextContent('正在生成');
    expect(branch).toBeInTheDocument();
    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    fireEvent.click(screen.getByText('创建并切换'));
    await waitFor(() => expect(branch).not.toBeInTheDocument());
    expect(fetch).toHaveBeenLastCalledWith(`${base}/versions/fork`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ messageId: 'm1', label: '向左' }),
    }));
    if (worldId) expect(useStore.getState().currentWritingSessionId).toBe('s1');
  });

  it('显示自动保存的版本并切换，重新打开时获取最新列表', async () => {
    const { fetch, list } = setup({ worldId });
    fetch.mockResolvedValueOnce(Response.json({ versions: [version] }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ versions: [] }));
    fireEvent.click(list);
    expect(await screen.findByText(version.preview)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`${base}/versions`, expect.any(Object));
    fireEvent.click(screen.getByRole('button', { name: /切换到重新生成前/ }));
    await waitFor(() => expect(list).not.toBeInTheDocument());
    expect(fetch).toHaveBeenLastCalledWith(`${base}/versions/switch`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ versionId: 'v1' }),
    }));
    fireEvent.click(screen.getByRole('button', { name: '故事版本' }));
    expect(await screen.findByText(/还没有其他版本/)).toBeInTheDocument();
  });
});

it('生成中不能切换或创建分支', () => {
  const { branch, list } = setup({ disabled: true });
  expect(branch).toBeDisabled();
  expect(list).toBeDisabled();
});
