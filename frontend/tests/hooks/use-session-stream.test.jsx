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
  return { ...hook, api, streams };
}

describe('useSessionStream', () => {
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
