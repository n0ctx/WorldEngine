import { buildPostgenToast } from '../api/postgen-error-toast.js';
import { log } from '../utils/logger.js';
import { areOptionsEqual, parseContinuationText, parseNextPromptStream } from '../utils/next-prompt.js';
import { useDiceStore } from '../state/dice.js';
import { toDanmakuBand } from '../utils/danmaku.js';

function handleDelta(isLive, isContinuation, text, options, delta) {
  if (!isLive()) return;
  if (isContinuation) {
    const next = text.continuingTextRef.current + delta;
    text.continuingTextRef.current = next;
    const parsed = parseContinuationText(next, true);
    if (parsed.options.length > 0) options.setCurrentOptions(parsed.options);
    text.setContinuingText(parsed.content);
    return;
  }
  const next = text.streamingTextRef.current + delta;
  text.streamingTextRef.current = next;
  const { display, options: parsedOptions } = parseNextPromptStream(next, true);
  text.setStreamingText(display);
  if (parsedOptions.length > 0) {
    options.streamingOptionsRef.current = parsedOptions;
    options.setCurrentOptions((prev) => (areOptionsEqual(prev, parsedOptions) ? prev : parsedOptions));
  }
}

function handleUserSaved(isLive, messages, realId) {
  if (!isLive()) return;
  const tempId = messages.tempUserIdRef.current;
  if (!tempId || !realId || tempId === realId) return;
  if (messages.messageListRef.current?.updateMessages) {
    messages.messageListRef.current.updateMessages((prev) =>
      prev.map((message) => message.id === tempId
        ? { ...message, _key: message._key ?? tempId, id: realId }
        : message)
    );
  }
  messages.tempUserIdRef.current = realId;
}

function handleDiceRolled(isLive, messages, { messageId, dice }) {
  if (!isLive()) return;
  if (messageId) {
    messages.messageListRef.current?.updateMessages?.((prev) =>
      prev.map((message) => (message.id === messageId ? { ...message, dice_rolls: dice } : message)));
  }
  useDiceStore.getState().playRoll(dice, messageId);
}

function handleDone(isLive, isContinuation, runId, streamKey, text, optionsState, messages, entries, memory, setGenerating, assistant, options) {
  if (!isLive()) return;
  if (options?.length) {
    optionsState.pendingOptionsRef.current = options;
    optionsState.setCurrentOptions(options);
  }
  if (assistant && entries.pendingEntriesRef.current.length > 0) {
    assistant = { ...assistant, activated_entries: entries.pendingEntriesRef.current };
  }
  if (assistant && !text.continuingMessageIdRef.current && messages.messageListRef.current?.appendMessage) {
    messages.messageListRef.current.appendMessage({ ...assistant, _key: streamKey });
    messages.assistantAppendedEarlyRef.current = true;
  } else if (assistant) {
    messages.pendingAssistantRef.current = assistant;
  }
  if (!isContinuation) setGenerating(false);
  memory.startMemoryWriting(isContinuation ? undefined : runId);
}

function handleDanmaku(isLive, setDanmakuBand, comments) {
  if (!isLive()) return;
  const arr = Array.isArray(comments) ? comments.filter((comment) => typeof comment === 'string' && comment.trim()) : [];
  if (arr.length === 0) return;
  setDanmakuBand(toDanmakuBand(arr));
}

function handleSuggestionFallback(isLive, mode, result) {
  if (!isLive()) return;
  if (result === 'started') {
    log.warn(`${mode}.suggestion_fallback_started`, null, { toast: '本轮选项缺失，正在补全…' });
  } else if (result === 'succeeded') {
    log.info(`${mode}.suggestion_fallback_succeeded`, null, { toast: '选项补全成功' });
  } else {
    log.error(`${mode}.suggestion_fallback_failed`, null, { toast: '选项补全失败' });
  }
}

function handleAborted(isLive, isContinuation, text, options, messages, memory, assistant) {
  if (!isLive()) return;
  if (!isContinuation) {
    options.pendingOptionsRef.current = [];
    options.streamingOptionsRef.current = [];
    options.setCurrentOptions([]);
    text.streamingTextRef.current = '';
  }
  memory.cancelMemoryWriting();
  if (assistant) messages.pendingAssistantRef.current = assistant;
}

function handleError(isLive, isContinuation, text, setErrorBubble, setGenerating, stopRef, mode, err) {
  if (!isLive()) return;
  const partial = isContinuation ? '' : text.streamingTextRef.current;
  const errMsg = typeof err === 'string' ? err : (err?.message || '生成失败');
  text.streamingTextRef.current = '';
  setErrorBubble({ partialContent: partial, errorMsg: errMsg });
  if (isContinuation) log.error(`${mode}.continue_failed`, err, { toast: errMsg });
  setGenerating(false);
  text.setStreamingText('');
  stopRef.current = null;
}

function handleTitleUpdated(callbackSessionId, isSameSession, sessionListBridge, setCurrentSession, title) {
  if (callbackSessionId) sessionListBridge.updateTitle?.(callbackSessionId, title);
  if (isSameSession()) setCurrentSession((prev) => (prev ? { ...prev, title } : prev));
}

function handleStateUpdated(isSameSession, isContinuation, runId, memory, signalState) {
  memory.stopMemoryWriting(isContinuation ? undefined : runId);
  if (isSameSession()) signalState('updated');
}

function handleStateUpdateFailed(isSameSession, isContinuation, runId, memory, signalState, evt) {
  memory.stopMemoryWriting(isContinuation ? undefined : runId);
  if (!isSameSession()) return;
  signalState('failed');
  log.error('state.update_failed', evt?.error, { toast: buildPostgenToast(evt, 'state') });
}

function handlePostprocessFailed(isSameSession, isContinuation, runId, memory, mode, evt) {
  memory.stopMemoryWriting(isContinuation ? undefined : runId);
  if (!isSameSession()) return;
  log.error(`${mode}.postprocess_failed`, evt?.error, { toast: buildPostgenToast(evt, 'postprocess') });
}

function handleMemoryRecallDone(isLive, stopMemoryRecalling, setRecallSummary, evt) {
  if (!isLive()) return;
  stopMemoryRecalling();
  setRecallSummary({ hit: evt?.hit ?? 0 });
}

function handleChapterTitleUpdated(isSameSession, extraCallbacks, chapterIndex, title) {
  if (isSameSession()) extraCallbacks.onChapterTitleUpdated?.(chapterIndex, title);
}

function handleStreamEnd(isLive, isContinuation, runId, memory, finalizeStream) {
  if (!isLive()) {
    if (!isContinuation) memory.stopMemoryWriting(runId);
    return;
  }
  finalizeStream(isContinuation ? null : runId);
}

export function createSessionStreamCallbacks({
  runId,
  sessionIdHint = null,
  continuationToken = null,
  regeneration = null,
  identity,
  text,
  options,
  messages,
  entries,
  memory,
  session,
  setDanmakuBand,
  setErrorBubble,
  setGenerating,
  stopRef,
  signalState,
  extraCallbacks = {},
  mode,
  finalizeStream,
}) {
  const isContinuation = continuationToken !== null;
  const isLive = () => (isContinuation
    ? identity.continuationTokenRef.current === continuationToken
    : identity.isCurrentStreamRun(runId));
  const callbackSessionId = sessionIdHint ?? identity.sessionIdRef.current ?? null;
  const isSameSession = () => (identity.sessionIdRef.current ?? null) === callbackSessionId;

  return {
    onDelta: (delta) => handleDelta(isLive, isContinuation, text, options, delta),
    onUserSaved: (realId) => handleUserSaved(isLive, messages, realId),
    onDone: (assistant, finalOptions) => {
      if (regeneration && !assistant?.content?.trim()) return;
      handleDone(isLive, isContinuation, runId, messages.streamingKey, text, options, messages, entries, memory, setGenerating, assistant, finalOptions);
    },
    onEntriesActivated: (activatedEntries) => {
      if (!isLive()) return;
      entries.pendingEntriesRef.current = Array.isArray(activatedEntries) ? activatedEntries : [];
    },
    onDanmaku: (comments) => handleDanmaku(isLive, setDanmakuBand, comments),
    onSuggestionFallbackStarted: () => handleSuggestionFallback(isLive, mode, 'started'),
    onSuggestionFallbackSucceeded: () => handleSuggestionFallback(isLive, mode, 'succeeded'),
    onSuggestionFallbackFailed: () => handleSuggestionFallback(isLive, mode, 'failed'),
    // 重生中断时服务端保留旧历史，半条回复不能当作新消息追加。
    onAborted: (assistant) => handleAborted(isLive, isContinuation, text, options, messages, memory, regeneration ? null : assistant),
    onEvent: (event) => {
      if (event.type === 'dice_rolled') handleDiceRolled(isLive, messages, event);
      if (event.type !== 'regeneration_originals' || !isLive() || !isSameSession()) return;
      setErrorBubble({ errorMsg: event.error, originals: event.originals });
    },
    onError: (err) => handleError(isLive, isContinuation, text, (error) => {
      setErrorBubble(regeneration ? { ...error, ...regeneration } : error);
    }, setGenerating, stopRef, mode, err),
    onTitleUpdated: (title) => handleTitleUpdated(callbackSessionId, isSameSession, session.sessionListBridge, session.setCurrentSession, title),
    onStateQueued: () => {
      if (isSameSession()) signalState('queued');
    },
    onStateUpdated: () => handleStateUpdated(isSameSession, isContinuation, runId, memory, signalState),
    onStateUpdateFailed: (evt) => handleStateUpdateFailed(isSameSession, isContinuation, runId, memory, signalState, evt),
    onPostprocessFailed: (evt) => handlePostprocessFailed(isSameSession, isContinuation, runId, memory, mode, evt),
    onStateRolledBack: () => {
      if (isSameSession()) signalState('updated');
    },
    onDiaryUpdated: () => {
      if (isLive()) signalState('diary');
    },
    onMemoryRecallStart: () => {
      if (isLive()) memory.startMemoryRecalling();
    },
    onMemoryRecallDone: (evt) => handleMemoryRecallDone(isLive, memory.stopMemoryRecalling, memory.setRecallSummary, evt),
    onChapterTitleUpdated: (chapterIndex, title) => handleChapterTitleUpdated(isSameSession, extraCallbacks, chapterIndex, title),
    onStreamEnd: () => handleStreamEnd(isLive, isContinuation, runId, memory, finalizeStream),
  };
}
