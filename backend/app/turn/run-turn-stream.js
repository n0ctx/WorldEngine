import { AsyncResource } from 'node:async_hooks';
import * as llm from '../../llm/index.js';
import { recordProviderSafetyEvent, toPublicProviderSafetySignal } from '../../services/provider-safety-events.js';
import { buildTurnPostgenTasks } from '../shared/postgen/build-turn-postgen-tasks.js';
import { runPostGenFlow } from '../shared/postgen/run-postgen-flow.js';
import { runStreamLifecycle } from '../shared/stream/create-stream-runner.js';
import { finalizeStreamOutput } from '../shared/stream/finalize-stream-output.js';
import { processStreamOutput, makeSuggestionFallbackCallbacks } from '../../services/chat.js';
import { rollTurnDice, saveRoundDice } from '../../services/dice-roll.js';
import { buildTurnContext } from './build-turn-context.js';
import { makeStreamErrorHandler } from './turn-helpers.js';
import { ALL_MESSAGES_LIMIT } from '../../utils/constants.js';
import { formatMeta } from '../../utils/logger.js';
import {
  closeSessionStreamSse,
  completeSessionStreamTask,
  createSessionStreamTask,
} from '../../services/session-stream-task-store.js';

/**
 * 本轮骰子：在装配提示词之前掷好并落库，之后生成失败或中断再重试，点数都不变。
 * 重新生成的候选稿成功前不能动原记录，新点数随正文在同一事务里提交。
 * 写作空输入没有玩家消息可挂，记到生成的正文上。
 */
function createTurnDice({ sessionId, worldId, candidate, request, emitSse }) {
  let reply = null;
  // 重新生成在只读的临时视图里掷骰，而发事件会写任务快照：绑定到视图外的上下文执行
  const announce = AsyncResource.bind((payload) => emitSse(payload));
  return {
    forReply: () => reply,
    roll() {
      const { record, rolled, changed } = rollTurnDice({ sessionId, worldId, ...request });
      if (!rolled) return record;
      const messageId = request.messageId ?? null;
      if (candidate) candidate.commitDice = () => saveRoundDice(messageId, record);
      else if (messageId) saveRoundDice(messageId, record);
      // 空结果也要记：否则续写这段正文时会误用玩家消息上那次的点数
      else reply = record ?? { status: 'rolled', results: [] };
      if (changed) announce({ type: 'dice_rolled', messageId, dice: record });
      return record;
    },
  };
}

/**
 * 一轮新生成：装配上下文 → 流式产出 → 落库 → 触发副模型后处理。
 * 两种模式共用，差异全部来自 mode 描述符。
 */
export async function runTurnStream({
  mode,
  sessionId,
  emitSse: rawEmitSse,
  attachSse,
  activeStreams,
  userMsgId,
  diaryInjection,
  stateRolledBack = false,
  candidate,
  dice = {},
}) {
  const log = mode.log;
  const startedAt = Date.now();
  const { session, worldId, characterIds } = mode.resolveScope(sessionId);

  log.info(
    `REQUEST START  ${formatMeta({
      session: sessionId.slice(0, 8),
      worldId: worldId?.slice(0, 8) ?? null,
      userMsgId: userMsgId?.slice(0, 8) ?? null,
    })}`
  );

  const task = createSessionStreamTask({
    sessionId,
    mode: mode.id,
    messages: candidate?.messages ?? mode.session.getMessages(sessionId, ALL_MESSAGES_LIMIT, 0),
    candidate: !!candidate,
  });
  attachSse?.(task);
  const taskId = task.id;
  const emitSse = (payload, opts) => rawEmitSse(payload, { ...opts, taskId });

  const turnDice = createTurnDice({ sessionId, worldId, candidate, request: dice, emitSse });
  const prepare = candidate?.prepare
    ?? (options => buildTurnContext(mode.id, sessionId, { ...options, dice: turnDice.roll() }));
  const onError = makeStreamErrorHandler({ log, label: 'STREAM ERROR', sessionId, taskId, emitSse });
  return runStreamLifecycle({
    sessionId,
    activeStreams,
    emitSse,
    stateRolledBack,
    userMsgId,

    beforeStream: async ({ sid }) => {
      const usageRef = {};

      emitSse({ type: 'memory_recall_start' });
      // memory_recall_done 由 assembler 内部经 onRecallEvent 推送，这里不再重复推一次
      const { messages, overrides, recallHitCount, activatedEntries } = await prepare({
        onRecallEvent(name, payload) {
          emitSse({ type: name, ...payload });
        },
        diaryInjection,
        rollDice: turnDice.roll,
      });

      if (activatedEntries.length > 0) {
        emitSse({ type: 'entries_activated', entries: activatedEntries });
      }

      log.info(
        `CONTEXT DONE  ${formatMeta({
          session: sid,
          msgs: messages.length,
          recall: recallHitCount,
          model: overrides.model || '',
          temperature: overrides.temperature,
          maxTokens: overrides.maxTokens,
        })}`
      );

      return { messages, overrides, usageRef, activatedEntries };
    },

    createStream: ({ controller, setup }) =>
      llm.chat(setup.messages, {
        ...setup.overrides,
        signal: controller.signal,
        usageRef: setup.usageRef,
        configScope: mode.llm.configScope,
        callType: mode.llm.callType.stream,
        conversationId: sessionId,
        llmCallContext: { mode: mode.id, sessionId, internalRequestId: taskId, stream: true },
        onProviderSignal: (signal) => {
          const saved = recordProviderSafetyEvent(signal);
          if (saved) emitSse({ type: 'provider_safety_signal', signal: toPublicProviderSafetySignal(saved) });
        },
      }),

    onError: event => onError(candidate ? { ...event, fullContent: '' } : event),

    onDone: async ({ sid, setup, fullContent, aborted, streamState }) => {
      if (candidate) candidate.signal = streamState.controller.signal;
      const { savedContent, options, savedAssistant } = await processStreamOutput(
        candidate && aborted ? '' : fullContent,
        aborted,
        worldId,
        sessionId,
        {
          mode: mode.id,
          candidate,
          createMessageFn: candidate?.save ?? (data => mode.session.createMessage({ ...data, dice_rolls: turnDice.forReply() })),
          touchSessionFn: mode.session.touch,
          suggestionEnabled: mode.suggestionEnabled(),
          promptMessages: setup.messages,
          configScope: mode.auxScope,
          ...makeSuggestionFallbackCallbacks(emitSse),
        }
      );

      log.info(
        `STREAM END  ${formatMeta({
          session: sid,
          chars: fullContent.length,
          aborted,
          ms: Date.now() - startedAt,
        })}`
      );

      if (candidate && savedAssistant) emitSse({ type: 'state_rolled_back' });
      if (candidate && !savedAssistant && !aborted) throw new Error('没有生成有效正文，原稿已保留');
      finalizeStreamOutput({
        assistant: savedAssistant,
        aborted,
        options,
        usageRef: setup.usageRef,
        activatedEntries: setup.activatedEntries,
        emitSse,
        streamState,
      });

      streamState.clear();

      if (!aborted && savedContent) {
        const messages = mode.session.getMessages(sessionId, ALL_MESSAGES_LIMIT, 0);
        if (messages.some((message) => message.role === 'user')) {
          const { hasSseWaits } = await runPostGenFlow({
            sessionId,
            worldId,
            mode: mode.id,
            taskSpecs: buildTurnPostgenTasks({
              mode,
              sessionId,
              worldId,
              characterIds,
              session,
              messages,
            }),
            streamState,
            sid,
            emitSse,
            onAllSettled() {
              completeSessionStreamTask(sessionId, taskId);
              closeSessionStreamSse(sessionId, taskId);
            },
          });
          if (hasSseWaits) return;
        }
      }

      if (aborted) {
        setTimeout(() => closeSessionStreamSse(sessionId, taskId), 0);
        return;
      }
      completeSessionStreamTask(sessionId, taskId);
      closeSessionStreamSse(sessionId, taskId);
    },
  });
}
