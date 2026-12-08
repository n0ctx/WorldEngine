import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../assistant/client/api.js', () => ({
  streamAgent: vi.fn(),
  resumeTask: vi.fn(),
  fetchTask: vi.fn(async () => null),
  recoverTask: vi.fn(async () => null),
  listRecoverableTasks: vi.fn(async () => []),
  cancelTask: vi.fn(),
  truncateFrom: vi.fn(),
  deleteMessage: vi.fn(),
}));
vi.mock('../../src/core/api/worlds.js', () => ({ getWorld: vi.fn() }));
vi.mock('../../src/core/api/characters.js', () => ({ getCharacter: vi.fn() }));
vi.mock('../../src/core/api/config.js', () => ({ getConfig: vi.fn() }));

import AssistantPanel from '../../../assistant/client/AssistantPanel.jsx';
import { useAssistantStore } from '../../../assistant/client/useAssistantStore.js';
import { fetchTask, resumeTask, streamAgent } from '../../../assistant/client/api.js';

describe('AssistantPanel 抽屉', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchTask.mockResolvedValue(null);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    streamAgent.mockResolvedValue(undefined);
    act(() => useAssistantStore.setState({ isOpen: false, messages: [], taskId: null, status: 'idle', error: null }));
  });

  it('收起时不可交互，打开后输入框获焦，Esc 关闭并把焦点还给触发按钮', () => {
    render(
      <>
        <button type="button">打开写卡助手</button>
        <AssistantPanel />
      </>,
    );
    const drawer = screen.getByRole('complementary', { hidden: true });
    expect(drawer).toHaveAttribute('inert');

    const trigger = screen.getByRole('button', { name: '打开写卡助手' });
    trigger.focus();
    act(() => useAssistantStore.getState().open());

    expect(drawer).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(screen.getByLabelText('给写卡助手的消息'));

    fireEvent.keyDown(document.activeElement, { key: 'Escape' });

    expect(useAssistantStore.getState().isOpen).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('第一轮的迟到恢复快照不能覆盖或中止正在发送的第二轮', async () => {
    const oldTask = { id: 'task-1', status: 'completed', messages: [{ id: 'a1', role: 'assistant', content: '第一轮回复' }] };
    let resolveSnapshot;
    fetchTask.mockImplementation(() => new Promise((resolve) => { resolveSnapshot = resolve; }));
    let finishSecond;
    streamAgent.mockImplementation(() => new Promise((resolve) => { finishSecond = resolve; }));
    act(() => useAssistantStore.setState({ isOpen: true, taskId: oldTask.id, status: oldTask.status, messages: oldTask.messages }));
    render(<AssistantPanel />);

    expect(fetchTask).toHaveBeenCalledWith(oldTask.id);
    const input = screen.getByLabelText('给写卡助手的消息');
    fireEvent.change(input, { target: { value: '第二轮问题' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    const second = streamAgent.mock.calls[0][0];
    expect(second).toMatchObject({ taskId: oldTask.id, message: '第二轮问题' });

    await act(async () => { resolveSnapshot({ ...oldTask, status: 'running' }); });
    expect(second.signal.aborted).toBe(false);
    expect(resumeTask).not.toHaveBeenCalled();
    expect(screen.getByText('第二轮问题')).toBeInTheDocument();
    await act(async () => {
      second.onEvent({ type: 'delta', messageId: 'a2', delta: '第二轮回复' });
      second.onEvent({ type: 'task_completed' });
      second.onEvent({ done: true });
      fetchTask.mockResolvedValue({ ...oldTask, messages: useAssistantStore.getState().messages });
      finishSecond();
    });
    expect(screen.getByText('第二轮回复')).toBeInTheDocument();
  });

  it('发送时先写入用户消息，再启动助手请求并清空输入框', async () => {
    render(<AssistantPanel />);
    act(() => useAssistantStore.getState().open());

    const input = screen.getByLabelText('给写卡助手的消息');
    fireEvent.change(input, { target: { value: '更新人物设定' } });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('发送'));
    });

    expect(streamAgent).toHaveBeenCalledWith(expect.objectContaining({
      taskId: null,
      message: '更新人物设定',
      messageId: expect.any(String),
    }));
    expect(useAssistantStore.getState().messages).toContainEqual(expect.objectContaining({
      role: 'user',
      content: '更新人物设定',
    }));
    expect(input).toHaveValue('');
  });
});
