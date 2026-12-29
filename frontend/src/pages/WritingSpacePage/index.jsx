import { useParams } from 'react-router-dom';
import PageLayout from '../layout/PageLayout.jsx';
import SessionTools from '../../components/state/SessionTools.jsx';
import NearbyPanel from './components/NearbyPanel.jsx';
import WorldTimelinePanel from '../../components/session/WorldTimelinePanel.jsx';
import { IconPlus } from '../../components/ui/icons.jsx';
import Button from '../../components/ui/Button.jsx';
import { log } from '../../core/utils/logger.js';
import useStore from '../../core/state/index.js';
import { usePageConfig } from '../../core/hooks/usePageConfig.js';
import { useConversationPageState } from '../../core/hooks/useConversationPageState.js';
import { useWorld } from '../../core/hooks/useWorld.js';
import { useWritingStream } from './hooks/useWritingStream.js';
import WritingSpaceConversationPane from './components/WritingSpaceConversationPane.jsx';
import { useWritingSpaceLifecycle, useWritingSpaceMode } from './hooks/useWritingSpaceLifecycle.js';
import { StoryVersions, VersionedStoryPage } from '../../components/chat/StoryVersions.jsx';

export default function WritingSpacePage() {
  return <VersionedStoryPage page={StorySession} />;
}

function StorySession({ reloadStory }) {
  const { worldId } = useParams();
  const config = usePageConfig('writing');
  useWritingSpaceMode();

  const world = useWorld(worldId);
  const pageState = useConversationPageState();
  const { inputBoxRef, messageListRef, memory } = pageState;

  const { memoryRecalling, memoryWriting, recallSummary } = memory;

  const stream = useWritingStream({ worldId, messageListRef, inputBoxRef, memory });
  const lifecycle = useWritingSpaceLifecycle({ worldId, stream, log });
  const { persona } = lifecycle;
  // 点选的故事线还在加载时，左侧选中态先移过去
  const pendingSessionId = useStore((s) => s.currentWritingSessionId);
  const {
    currentSession, setCurrentSession, setPendingDiaryInject, stateTick, diaryTick,
    stateQueuedTick, stateFailedTick,
  } = stream;

  return (
    <PageLayout
      leftLabel="故事线列表"
      rightLabel="附近角色与状态"
      left={(
        <WorldTimelinePanel
          worldId={worldId}
          currentMode="writing"
          currentSessionId={pendingSessionId ?? currentSession?.id}
          onActiveSessionDeleted={lifecycle.handleActiveWritingSessionDeleted}
          onActiveSessionRenamed={(title) => setCurrentSession((prev) => (prev ? { ...prev, title } : prev))}
        />
      )}
      leftActions={(
        <Button size="sm" variant="secondary" onClick={lifecycle.handleCreateWritingSession}>
          <IconPlus size={16} />
          新建故事线
        </Button>
      )}
      rightActions={<SessionTools sessionId={currentSession?.id} worldId={worldId} />}
      recall={{ memoryRecalling, memoryWriting, recallSummary }}
      main={(
        <StoryVersions
          sessionId={currentSession?.id}
          worldId={worldId}
          disabled={stream.generating || stream.impersonating || !!pendingSessionId}
          reloadStory={reloadStory}
        >
          <WritingSpaceConversationPane
            worldId={worldId}
            world={world}
            config={config}
            pageState={pageState}
            lifecycle={lifecycle}
            stream={stream}
          />
        </StoryVersions>
      )}
      right={(
        <NearbyPanel
          worldId={worldId}
          sessionId={currentSession?.id}
          stateTick={stateTick}
          diaryTick={diaryTick}
          stateQueuedTick={stateQueuedTick}
          stateFailedTick={stateFailedTick}
          persona={persona}
          onDiaryInject={setPendingDiaryInject}
        />
      )}
    />
  );
}
