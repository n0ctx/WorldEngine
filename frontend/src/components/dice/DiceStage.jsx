import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useMotion } from '../../core/hooks/useMotion.js';
import { useDiceStore } from '../../core/state/dice.js';
import { dieShape } from '../../core/dice/polyhedra.js';
import { formatBand } from '../../core/dice/diceRules.js';
import RollingDie from './RollingDie.jsx';

const MotionButton = motion.button;
const MAX_ROLLING = 6;
/** 停稳后结果留在台上的时间；之后看玩家消息下的骰子记录 */
const HOLD_MS = 900;
const DIE_STAGGER = 0.06;
const SCROLL_INTERVAL_MS = 60;

const describe = ({ name, faces, value, band }) => `${name}，${faces} 面，掷出 ${value}${band ? `，命中 ${formatBand(band)}` : ''}`;

// 没有对应骰形的面数：停稳前数字滚动。只是演出，最后停在后端给的点数上
function RollingNumber({ faces, value, rolling }) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!rolling) return undefined;
    const timer = setInterval(() => setShown(1 + Math.floor(Math.random() * faces)), SCROLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [faces, rolling]);
  return rolling ? shown : value;
}

function StageDie({ result, index, playKey, landed }) {
  const { faces, value, name } = result;
  const { generic } = dieShape(faces);
  return (
    <span className="we-dice-stage__die" data-landed={landed || undefined} data-hit={(landed && result.band) ? '' : undefined}>
      <RollingDie faces={faces} value={value} playKey={playKey} delay={index * DIE_STAGGER} seed={playKey + index} />
      <span className="we-dice-stage__value">
        {generic ? <RollingNumber faces={faces} value={value} rolling={!landed} /> : (landed ? value : '…')}
      </span>
      <span className="we-dice-stage__name">{name}</span>
    </span>
  );
}

function StagePanel({ roll, onLand, onEnd }) {
  const m = useMotion();
  const { key, results, landed } = roll;
  const shown = results.slice(0, MAX_ROLLING);
  const rest = results.slice(MAX_ROLLING);
  const rollMs = m.reduced ? 0 : (m.pack.traits.roll.duration + (shown.length - 1) * DIE_STAGGER) * 1000;

  useEffect(() => {
    const land = setTimeout(() => onLand(key), rollMs);
    const end = setTimeout(() => onEnd(key), rollMs + HOLD_MS);
    return () => { clearTimeout(land); clearTimeout(end); };
  }, [key, onLand, onEnd, rollMs]);

  return (
    <MotionButton
      type="button"
      className="we-dice-stage__panel we-material"
      aria-label="收起掷骰结果"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onEnd(key)}
      variants={m.variant('enter')}
      initial="hidden"
      animate="visible"
      exit="exit"
      transition={m.transition('enter')}
    >
      {shown.map((result, index) => (
        <StageDie key={`${result.diceId}-${index}`} result={result} index={index} playKey={key} landed={landed} />
      ))}
      {rest.length > 0 && (
        <span className="we-dice-stage__rest">
          {landed ? rest.map(({ name, value }) => `${name} ${value}`).join('、') : `另有 ${rest.length} 颗`}
        </span>
      )}
    </MotionButton>
  );
}

/** 掷骰台：浮在输入框上方，不拦正文，点一下就收起。 */
export default function DiceStage() {
  const roll = useDiceStore((state) => state.roll);
  const landRoll = useDiceStore((state) => state.landRoll);
  const endRoll = useDiceStore((state) => state.endRoll);
  return (
    <div className="we-dice-stage">
      <span className="sr-only" role="status" aria-live="polite">{roll ? roll.results.map(describe).join('；') : ''}</span>
      <AnimatePresence mode="wait">
        {roll && <StagePanel key={roll.key} roll={roll} onLand={landRoll} onEnd={endRoll} />}
      </AnimatePresence>
    </div>
  );
}
