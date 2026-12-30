import { IconFastForward, IconUserPen } from '../ui/icons.jsx';
import { StoryVersionsButton } from './StoryVersions.jsx';
import DiceTray from '../dice/DiceTray.jsx';
import IconButton from '../ui/IconButton.jsx';

// 点击工具条按钮时不让输入框失焦；动作本身走 onClick，键盘 Enter/Space 同样可触发
function keepInputFocus(e) {
  e.preventDefault();
}

export default function InputBoxToolbar({
  pagerSlot,
  generating,
  onContinue,
  onImpersonate,
  worldId,
}) {
  return (
    <div className="we-chat-input__toolbar">
      <StoryVersionsButton />
      <div className="we-chat-input__toolbar-pager">{pagerSlot}</div>
      <div className="we-chat-quick-actions">
        <DiceTray worldId={worldId} disabled={generating} />
        <IconButton
          size="sm"
          label="续写故事或回复最后一条消息"
          onMouseDown={keepInputFocus}
          onClick={() => onContinue?.()}
          disabled={generating}
        >
          <IconFastForward size={16} />
        </IconButton>
        <IconButton
          size="sm"
          label="AI 替你写一条消息"
          onMouseDown={keepInputFocus}
          onClick={() => onImpersonate?.()}
          disabled={generating}
        >
          <IconUserPen size={16} />
        </IconButton>
      </div>
    </div>
  );
}
