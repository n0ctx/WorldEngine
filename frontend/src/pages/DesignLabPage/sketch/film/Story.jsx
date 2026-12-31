import { useEffect, useRef, useState } from 'react';
import { TARGET, answerTo, choicesFor, opening, rollDie } from './story.js';

const HOLD_MS = 1100;
const RESULT_MS = 1500;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export default function Story({ name, reduced, hidden, onAdvance, onFate }) {
  const [beats, setBeats] = useState(() => [{ lines: opening(name) }]);
  const [used, setUsed] = useState([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const latest = useRef(null);
  const page = useRef(null);
  const scroller = useRef(null);
  const choices = choicesFor(name).filter((item) => !used.includes(item.id));

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (beats.length > 1) scroller.current?.scrollTo?.({ top: latest.current.offsetTop - 72, behavior: reduced ? 'auto' : 'smooth' });
  }, [beats, reduced]);

  // 掷骰时正文不可聚焦，等它回来再把焦点放回去
  useEffect(() => {
    if (beats.length > 1 && !hidden) page.current?.focus({ preventScroll: true });
  }, [beats, hidden]);

  function add(action, lines, result) {
    setBeats((all) => [...all, { action, lines, result }]);
    onAdvance();
  }

  async function choose(choice) {
    if (busy) return;
    if (!choice.luck) {
      setUsed([...used, choice.id]);
      add(choice.label, choice.reply);
      return;
    }
    setBusy(true);
    const roll = rollDie();
    const won = roll >= TARGET;
    if (!reduced) {
      onFate({ text: `掷出 ${TARGET} 或更高就能成` });
      await wait(HOLD_MS);
      if (!alive.current) return;
      onFate({ roll, text: won ? '成了' : '没成' });
      await wait(RESULT_MS);
      if (!alive.current) return;
      onFate(null);
    }
    setUsed([...used, choice.id]);
    add(choice.label, won ? choice.win : choice.lose, `掷出 ${roll}，${won ? '成了' : '没成'}`);
    setBusy(false);
  }

  function submit(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    add(text, answerTo(name));
  }

  return (
    <article className="we-sketch-film__story" tabIndex={-1} ref={page} data-off={hidden} inert={hidden} aria-label="示例正文">
      <div className="we-sketch-film__scroll" ref={scroller}>
        <p className="we-sketch-film__note">示例正文，不会保存</p>
        {beats.map((beat, i) => (
          <section key={i} ref={i === beats.length - 1 ? latest : null}>
            {beat.action && <p className="we-sketch-film__action">{beat.action}{beat.result && <span>{beat.result}</span>}</p>}
            {beat.lines.map((line, j) => <p key={line} style={{ '--line': j }}>{line}</p>)}
          </section>
        ))}
        {choices.length > 0 && (
          <ul className="we-sketch-film__choices" aria-label="接下来" key={used.length}>
            {choices.map((choice) => (
              <li key={choice.id}>
                <button type="button" onClick={() => choose(choice)}>{choice.label}{choice.luck && <span>看运气</span>}</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form onSubmit={submit}>
        <input aria-label="写下你要做的事" placeholder="或者，写下你要做的事" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button disabled={!draft.trim()}>写入</button>
      </form>
    </article>
  );
}
