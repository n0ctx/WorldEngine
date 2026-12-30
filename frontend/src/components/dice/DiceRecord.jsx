import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useDiceStore, useWorldDice } from '../../core/state/dice.js';
import { fillPrompt, formatBand } from '../../core/dice/diceRules.js';
import Button from '../ui/Button.jsx';
import Dialog from '../ui/Dialog.jsx';
import { IconDie } from '../ui/icons.jsx';
import RollingDie from './RollingDie.jsx';

const MAX_CHIPS = 6;

function ResultDetail({ result, userName }) {
  const { name, faces, value, band, prompt, binding, skipped } = result;
  return (
    <li className="we-dice-detail">
      {!skipped && <RollingDie faces={faces} value={value} size={44} />}
      <div className="we-dice-detail__body">
        <strong>{name}</strong>
        <p>{skipped ? `这轮没掷：${skipped}` : `${faces} 面，掷出 ${value}`}</p>
        {binding && !skipped && <p>面数来自「{binding.label}」= {binding.value}</p>}
        {!skipped && <p>{band ? `命中 ${formatBand(band)}` : '没有命中任何区间，这轮不影响故事'}</p>}
        {prompt && <blockquote>{fillPrompt(prompt, { value, faces, userName })}</blockquote>}
      </div>
    </li>
  );
}

/** 一条消息的掷骰记录：每颗一枚，点开看详情；玩家消息上可以重掷。 */
export default function DiceRecord({ message, userName, onReroll }) {
  const record = message.dice_rolls;
  const [open, setOpen] = useState(false);
  const rolling = useDiceStore(({ roll }) => Boolean(roll) && !roll.landed && roll.messageId === message.id);
  if (record?.status !== 'rolled' || record.results.length === 0) return null;
  const shown = record.results.slice(0, MAX_CHIPS);
  const rest = record.results.length - shown.length;
  return (
    <div className="we-dice-record" role="group" aria-label="本轮掷骰">
      {shown.map((result, index) => (
        <Button key={`${result.diceId}-${index}`} variant="secondary" size="sm" onClick={() => setOpen(true)}
          aria-label={result.skipped ? `${result.name}，没掷，查看原因` : `${result.name}，${result.faces} 面掷出 ${result.value}，查看详情`}>
          <IconDie size={14} />
          {result.name}
          <span className="we-dice-record__value">{result.skipped ? '未掷' : (rolling ? '…' : result.value)}</span>
        </Button>
      ))}
      {rest > 0 && <Button variant="text" size="sm" onClick={() => setOpen(true)}>另有 {rest} 颗</Button>}
      <AnimatePresence>
        {open && (
          <Dialog
            title="本轮掷骰"
            description={onReroll ? '重新生成会沿用这些点数。重掷会换新点数，并重写这条消息之后的内容；旧内容保存在故事版本里。' : undefined}
            onClose={() => setOpen(false)}
            footer={onReroll && <Button onClick={() => { setOpen(false); onReroll(message.id); }}>重掷并重写</Button>}
            bodyClassName="we-type-ui"
          >
            <ul className="we-dice-details">
              {record.results.map((result, index) => <ResultDetail key={`${result.diceId}-${index}`} result={result} userName={userName} />)}
            </ul>
          </Dialog>
        )}
      </AnimatePresence>
    </div>
  );
}

/** 没掷过骰子的玩家消息，在世界有自动骰子时可以补掷。 */
export function RollButton({ message, worldId, onReroll }) {
  const hasAuto = useWorldDice(worldId).some((die) => die.enabled && die.trigger_mode === 'auto');
  if (!hasAuto || !onReroll || message.dice_rolls?.results.length > 0 || String(message.id).startsWith('__')) return null;
  return (
    <Button variant="text" size="sm" aria-label="掷骰并重写这条消息的回复" onClick={() => onReroll(message.id)}>
      <IconDie size={16} />
      掷骰
    </Button>
  );
}
