import DiceStage from '../../../components/dice/DiceStage.jsx';
import Button from '../../../components/ui/Button.jsx';
import { useDiceStore } from '../../../core/state/dice.js';
import SlotSection from '../SlotSection.jsx';

const sample = (faces, name = `${faces} 面`) => {
  const value = 1 + Math.floor(Math.random() * faces);
  const hit = value <= faces / 4 || value > (faces * 3) / 4;
  return { diceId: `lab-${faces}-${name}`, name, faces, value, band: hit ? { min: value, max: value } : null, prompt: '', skipped: null };
};
const SETS = [
  { label: '常见骰形', build: () => [4, 6, 8, 10, 12, 20].map((faces) => sample(faces)) },
  { label: '一颗 20 面', build: () => [sample(20, '能力判定')] },
  { label: '37 面和 1000 面', build: () => [sample(37), sample(1000)] },
  { label: '九颗', build: () => Array.from({ length: 9 }, (_, i) => sample(20, `判定 ${i + 1}`)) },
];

export function DiceRollDemo() {
  const playRoll = useDiceStore((state) => state.playRoll);
  return (
    <SlotSection
      id="dice-roll"
      stageClassName="we-design-lab__pane we-design-lab__pane--composer"
      actions={SETS.map(({ label, build }) => (
        <Button key={label} variant="secondary" size="sm" onClick={() => playRoll({ results: build() })}>{label}</Button>
      ))}
    >
      <div className="we-chat-input"><DiceStage /></div>
    </SlotSection>
  );
}
