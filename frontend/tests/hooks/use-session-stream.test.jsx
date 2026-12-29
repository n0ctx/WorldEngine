import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { parseSSEStream } from '../../src/core/api/stream-parser.js';
import { useSessionStream } from '../../src/core/hooks/useSessionStream.js';

function setup() {
  const streams = [];
  const api = {
    send: vi.fn((sessionId, content, attachments, callbacks) => {
      streams.push(callbacks);
      return vi.fn();
    }),
    regenerate: vi.fn(() => vi.fn()),
    editAndRegenerate: vi.fn(() => vi.fn()),
    stop: vi.fn(),
  };
  const messages = [
    { id: 'u1', role: 'user', content: '你好' },
    { id: 'a1', role: 'assistant', content: '你好呀' },
  ];
  const messageListRef = {
    current: {
      messagesRef: { current: messages },
      appendMessage: (message) => messages.push(message),
      updateMessages: vi.fn(),
    },
  };
  const memory = {
    setRecallSummary: vi.fn(),
    startMemoryRecalling: vi.fn(),
    stopMemoryRecalling: vi.fn(),
    startMemoryWriting: vi.fn(),
    stopMemoryWriting: vi.fn(),
    cancelMemoryWriting: vi.fn(),
    clearMemoryState: vi.fn(),
  };
  const hook = renderHook(() => useSessionStream({
    mode: 'chat',
    api,
    sessionListBridge: {},
    messageListRef,
    inputBoxRef: { current: null },
    memory,
  }));
  act(() => hook.result.current.enterSession({ id: 's1' }));
  return { ...hook, api, streams, messages };
}

describe('useSessionStream', () => {
  it('停止重新生成时丢弃半条回复，重新加载服务端保留的历史', async () => {
    const { result, api, messages } = setup();
    api.stop.mockResolvedValue({ active: true });
    act(() => result.current.handleRegenerateMessage('a1'));
    const callbacks = api.regenerate.mock.calls[0][2];
    await act(async () => result.current.handleStop());
    act(() => {
      callbacks.onAborted({ id: 'partial', content: '尚未写完' });
      callbacks.onStreamEnd();
    });
    expect(messages.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(result.current.messageListKey).toBe(1);
  });

  it('旧回复重新生成失败后，重试仍从原位置开始，不改写最后一轮', () => {
    const { result, api, messages } = setup();
    messages.push({ id: 'u2', role: 'user' }, { id: 'a2', role: 'assistant' });
    act(() => result.current.handleRegenerateMessage('a1'));
    const callbacks = api.regenerate.mock.calls[0][2];
    act(() => {
      callbacks.onError('失败');
      callbacks.onStreamEnd();
    });
    expect(result.current.messageListKey).toBe(1);
    act(() => result.current.handleRetryAfterError());
    expect(api.regenerate).toHaveBeenLastCalledWith('s1', 'u1', expect.any(Object));
  });

  it('从用户消息分支后，续写会生成对应回复，不会续写更早的 AI 消息', async () => {
    const { result, api, messages } = setup();
    messages[1].next_options = ['过期选项'];
    messages.push({ id: 'u2', role: 'user', content: '往右走' });
    api.recoverStream = vi.fn(async () => null);
    await act(async () => result.current.handleMessagesLoaded(messages));
    expect(result.current.currentOptions).toEqual([]);
    expect(api.regenerate).not.toHaveBeenCalled();
    act(() => result.current.handleContinue());
    expect(api.regenerate).toHaveBeenCalledWith('s1', 'u2', expect.any(Object));
  });

  it('重新生成没有正文时重新加载原文，不展示空消息或无效选项', () => {
    const { result, api, messages } = setup();
    act(() => result.current.handleRegenerateMessage('a1'));
    const callbacks = api.regenerate.mock.calls[0][2];
    act(() => {
      callbacks.onDone({ id: 'empty', content: '  ' }, ['错误选项']);
      callbacks.onStreamEnd();
    });
    expect(result.current.messageListKey).toBe(1);
    expect(result.current.currentOptions).toEqual([]);
    expect(messages.map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  it.each([false, true])('编辑重试根据已保存的正文决定是否重新提交编辑：%s', (saved) => {
    const { result, api, messages } = setup();
    act(() => result.current.handleEditMessage('u1', '新正文'));
    const callbacks = api.editAndRegenerate.mock.calls[0][3];
    act(() => {
      callbacks.onError('失败');
      callbacks.onStreamEnd();
    });
    const original = messages.shift();
    messages.length = 0;
    act(() => result.current.handleRetryAfterError());
    expect(result.current.errorBubble).toMatchObject({ errorMsg: '失败' });
    messages.push(saved ? { ...original, content: '新正文' } : original);
    act(() => result.current.handleRetryAfterError());
    expect(api.editAndRegenerate).toHaveBeenCalledTimes(saved ? 1 : 2);
    expect(api.regenerate).toHaveBeenCalledTimes(saved ? 1 : 0);
  });

  it.each(['aborted', 'empty'])('重连后未完成的重生不追加残留消息：%s', async (kind) => {
    const { result, api, messages } = setup();
    api.recoverStream = vi.fn(async () => ({ sessionId: 's1', status: 'running', messages: messages.slice(0, 1) }));
    api.subscribeStream = vi.fn(() => vi.fn());
    await act(async () => result.current.handleMessagesLoaded(messages));
    const callbacks = api.subscribeStream.mock.calls[0][1];
    act(() => {
      if (kind === 'aborted') callbacks.onAborted({ id: 'partial', content: '尚未写完' });
      else callbacks.onDone({ id: 'empty', content: '' });
      callbacks.onStreamEnd();
    });
    expect(result.current.messageListKey).toBe(1);
    expect(messages.map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  const originals = [{ content: '原回答', options: ['原选项'] }];

  it('重新生成失败后显示可复制原文，切换会话后忽略迟到事件', async () => {
    const { result, api } = setup();
    act(() => result.current.handleRegenerateMessage('a1'));
    const callbacks = api.regenerate.mock.calls[0][2];
    const event = { type: 'regeneration_originals', originals, error: '失败' };
    await act(async () => {
      const events = [{ type: 'error', error: '失败' }, event];
      await parseSSEStream(new Response(events.map((item) => `data: ${JSON.stringify(item)}\n\n`).join('')), callbacks);
      callbacks.onStreamEnd();
    });
    expect(result.current.errorBubble).toEqual({ errorMsg: '失败', originals });
    expect(result.current.generating).toBe(false);
    act(() => result.current.enterSession({ id: 's2' }));
    act(() => callbacks.onEvent(event));
    expect(result.current.errorBubble).toBeNull();
  });

  it('重启后只显示原文备份，不恢复为会话消息或重新订阅', async () => {
    const { result, api } = setup();
    api.recoverStream = vi.fn(async () => ({ sessionId: 's1', status: 'failed', originals, error: '中断' }));
    api.subscribeStream = vi.fn();
    await act(async () => result.current.handleMessagesLoaded([]));
    expect(result.current.errorBubble).toEqual({ errorMsg: '中断', originals });
    expect(result.current.generating).toBe(false);
    expect(api.subscribeStream).not.toHaveBeenCalled();
  });

  it('生成中拿到的重新生成回调，在停止后仍能发起重新生成', async () => {
    const { result, api, streams } = setup();

    await act(() => result.current.handleSend('继续', []));
    expect(result.current.generating).toBe(true);
    const regenerateFromGeneratingRender = result.current.handleRegenerateMessage;

    act(() => {
      streams[0].onAborted(null);
      streams[0].onStreamEnd();
    });
    expect(result.current.generating).toBe(false);

    act(() => regenerateFromGeneratingRender('a1'));
    expect(api.regenerate).toHaveBeenCalledWith('s1', 'u1', expect.any(Object));
    expect(result.current.generating).toBe(true);
  });
});
