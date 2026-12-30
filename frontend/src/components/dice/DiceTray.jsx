import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useClickOutside } from '../../core/hooks/useClickOutside.js';
import { useEscapeKey } from '../../core/hooks/useEscapeKey.js';
import { useMotion } from '../../core/hooks/useMotion.js';
import { useDiceStore, useWorldDice } from '../../core/state/dice.js';
import { PROMPT_WARN_CHARS, maxPromptChars } from '../../core/dice/diceRules.js';
import { log } from '../../core/utils/logger.js';
import Button from '../ui/Button.jsx';
import { IconCheck, IconDie } from '../ui/icons.jsx';

const MotionDiv = motion.div;
const facesText = (die) => (die.face_source === 'fixed' ? `${die.faces} 面` : `随「${die.field_label ?? '已失效'}」`);

function TrayPanel({ worldId, manual, auto, warn }) {
  const m = useMotion();
  const navigate = useNavigate();
  const location = useLocation();
  const armed = useDiceStore((state) => state.armed);
  const toggle = useDiceStore((state) => state.toggle);
  return (
    <MotionDiv
      className="we-menu we-dice-tray__panel"
      role="group"
      aria-label="骰子"
      variants={m.variant('enter')}
      initial="hidden"
      animate="visible"
      exit="exit"
      transition={m.transition('enter')}
    >
      {manual.length + auto.length === 0 && <p className="we-dice-tray__label">这个世界还没有启用的骰子。骰子可以决定一次行动的成败，或带来随机事件。</p>}
      {manual.length > 0 && <p className="we-dice-tray__label">点亮后，下次发送时掷</p>}
      {manual.map((die) => {
        const on = armed.includes(die.id);
        return (
          <button key={die.id} type="button" aria-pressed={on} className={`we-menu__item${on ? ' is-active' : ''}`} onClick={() => toggle(die.id)}>
            <span className="we-menu__label">{die.name}</span>
            <span className="we-menu__hint">{facesText(die)}</span>
            {on && <IconCheck size={14} className="we-menu__check" />}
          </button>
        );
      })}
      {auto.length > 0 && (
        <p className="we-dice-tray__label">每轮自动掷：{auto.map((die) => die.name).join('、')}</p>
      )}
      {warn > 0 && <p className="we-dice-tray__label">提示词较长，一轮最多注入约 {warn} 字，会占用上下文。</p>}
      <Button variant="text" size="sm" onClick={() => navigate(`/worlds/${worldId}/edit`, { state: { backgroundLocation: location, tab: 'dice' } })}>
        {manual.length + auto.length === 0 ? '去添加骰子' : '管理骰子'}
      </Button>
    </MotionDiv>
  );
}

/** 输入框工具条上的骰子盘。没有启用的骰子时也显示，点开引导去添加。 */
export default function DiceTray({ worldId, disabled }) {
  const rootRef = useRef(null);
  const [open, setOpen] = useState(false);
  const load = useDiceStore((state) => state.load);
  const enterWorld = useDiceStore((state) => state.enterWorld);
  const armed = useDiceStore((state) => state.armed);
  const dice = useWorldDice(worldId).filter((die) => die.enabled);
  const manual = dice.filter((die) => die.trigger_mode === 'manual');
  const auto = dice.filter((die) => die.trigger_mode === 'auto');
  const armedCount = manual.filter((die) => armed.includes(die.id)).length;
  const chars = maxPromptChars(dice);

  useEffect(() => {
    enterWorld(worldId);
    const refresh = () => { if (worldId) load(worldId).catch((err) => log.warn('dice.load_failed', err)); };
    refresh();
    // 写卡助手改了骰子或状态字段后重新读取
    window.addEventListener('we:world-updated', refresh);
    return () => window.removeEventListener('we:world-updated', refresh);
  }, [enterWorld, load, worldId]);
  useClickOutside(rootRef, () => setOpen(false));
  useEscapeKey(() => setOpen(false), open);

  if (!worldId) return null;
  return (
    <div ref={rootRef} className="we-dice-tray">
      <AnimatePresence>
        {open && <TrayPanel worldId={worldId} manual={manual} auto={auto} warn={chars > PROMPT_WARN_CHARS ? chars : 0} />}
      </AnimatePresence>
      <Button
        type="button"
        variant="text"
        size="sm"
        aria-label={armedCount > 0 ? `骰子，已点亮 ${armedCount} 颗` : '骰子'}
        aria-expanded={open}
        data-armed={armedCount > 0 || undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
      >
        <IconDie size={16} />
        骰子
        {armedCount > 0 && <span className="we-dice-tray__count" aria-hidden="true">{armedCount}</span>}
      </Button>
    </div>
  );
}
