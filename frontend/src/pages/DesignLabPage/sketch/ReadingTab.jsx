import { useEffect, useRef, useState } from 'react';
import Compare from './Compare.jsx';
import WorldsGrid from '../../WorldsPage/WorldsGrid.jsx';
import MessageItem from '../../../components/chat/MessageItem.jsx';
import CardBasicForm from '../../../components/card-edit/CardBasicForm.jsx';
import { WORLDS } from '../demos/fixtures.js';
import lettering from './art/lettering.webp';

const noop = () => {};
const worlds = [
  ['雾港来信', '潮水退去之后', '刚刚'],
  ['长安夜行', '西市的最后一盏灯', '昨天'],
  ['群星之外', '回声抵达之前', '12 月 25 日'],
].map(([name, description, time], i) => ({ ...WORLDS[i], name, description, time }));
const cast = [
  { name: '艾琳·霍尔', description: '港务局档案管理员', story: '她在旧港区长大。父亲失踪的那年，她接手了灯塔的航海日志。每到月末，她都会把最后一页撕下来，折好，藏进大衣的夹层。', voice: '她从不直接说出日期，总是用潮汐来记事。' },
  { name: '维克多', description: '最后一班渡船的船长', story: '十二年前，他把一位乘客送到了海图上没有标记的小岛。那人付了往返的船钱。', voice: '说话很慢。遇到难答的问题，就低头卷一支烟。' },
];
const prompts = [{ key: 'story', label: '人物背景' }, { key: 'voice', label: '说话方式' }];
const turns = [
  '雨已经停了。艾琳坐在镜子前，膝上搁着一封还没拆的信。\n\n「你听见了吗？」',
  '我走到她身旁，顺着她的视线望去。',
  '镜子里，背后那扇玻璃柜门轻轻颤了一下。\n\n笃。笃。停了一会儿，又是两声。',
];

function Shelf({ open }) {
  return <div className="we-sketch-arrival">
    <small>旧港区 · 十一月十七日 · 退潮前</small>
    <h2><img src={lettering} alt="雾港来信" /></h2>
    <p>末班渡船已经离岸。<br />港务局的二楼，还亮着一盏灯。</p>
    <button onClick={() => open('试读')}>走进档案室</button>
    <details><summary>其他世界</summary>
      {worlds.slice(1).map(world => <p key={world.id}>{world.name} · {world.description}</p>)}
    </details>
  </div>;
}

const ticket = '我把船票递给艾琳，等她开口。';
const keepTicket = '我悄悄收起船票。';
const ending = {
  return: '艾琳把信翻过来。信封背面的缺口，和船票的撕痕严丝合缝。\n\n「父亲买的是往返票。」她吹灭了蜡烛。「走吧，去接他。」',
  keep: '我把船票收进口袋。发条鸟突然开口，声音沙哑得像个老人。\n\n「艾琳，告诉维克多，回程不用等我了。」',
};

function Manuscript({ open }) {
  const [lines, setLines] = useState(turns);
  const [draft, setDraft] = useState('');
  const [editing, edit] = useState(null);
  const [choice, choose] = useState(null);
  const [action, take] = useState(null);
  const taken = action?.branch;
  const result = useRef(null);
  const input = useRef(null);
  useEffect(() => {
    if (choice) result.current?.focus();
  }, [choice]);
  function prepare(branch, text) {
    take({ branch, text, start: draft.length });
    setDraft(value => value + text);
    input.current?.focus();
  }
  return <article className="we-sketch-prose">
    <header><button onClick={() => open('书架')}>回到码头</button><button onClick={() => open('人物')}>翻看人事簿</button></header>
    <small>港务局二楼 · 档案室</small>
    {lines.map((line, i) => editing === i
      ? <form key={i} onSubmit={(event) => {
          event.preventDefault();
          const value = event.currentTarget.elements.passage.value.trim();
          if (value) { setLines(lines.map((text, j) => i === j ? value : text)); edit(null); }
        }}>
          <textarea aria-label="修改段落" name="passage" defaultValue={line} rows={6} />
          <button>完成</button> <button type="button" onClick={() => edit(null)}>取消</button>
        </form>
      : <button key={i} className="we-sketch-passage" data-player={i === 1 || i > 2} disabled={editing !== null} onClick={() => edit(i)} title="点击修改段落">
          {line}<span aria-hidden="true">编辑</span>
        </button>)}
    {!choice && <details className="we-sketch-clue">
      <summary>拉开身后的柜门</summary>
      <p>一只金属发条鸟歪倒在柜子里。它的喙又敲了一下玻璃。翅膀下压着半张渡船票，背面是艾琳的字迹。</p>
      <div className="we-sketch-ticket" role="group" aria-label="渡船票">
        <strong>旧港轮渡</strong><span>回程 · 潮汐岛至旧港</span><small>№ 0174</small>
      </div>
      <button onClick={() => prepare('return', ticket)} disabled={taken}>拿起船票，准备询问艾琳</button>
      <button onClick={() => prepare('keep', keepTicket)} disabled={taken}>先收起船票</button>
    </details>}
    {choice && <div className="we-sketch-outcome" tabIndex={-1} ref={result}>
      <p>{ending[choice]}</p>
      <button disabled={editing !== null} onClick={() => { choose(null); take(null); setLines(lines.slice(0, -1)); }}>回到拿起船票之前</button>
    </div>}
    {!choice && <form className="we-sketch-entry" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.trim()) return;
      setLines([...lines, draft.trim()]);
      if (taken) choose(taken);
      setDraft('');
    }}>
      <textarea ref={input} rows={2} aria-label="下一步行动" placeholder="接下来，你想做什么？" value={draft} onChange={e => {
        const next = e.target.value;
        setDraft(next);
        if (action) {
          const { start, text } = action;
          const shifted = start + next.length - draft.length;
          if (shifted >= 0 && next.slice(shifted) === draft.slice(start)) take({ ...action, start: shifted });
          else if (!next.startsWith(draft.slice(0, start + text.length))) take(null);
        }
      }} />
      <button disabled={!draft.trim() || editing !== null}>写入</button>
      {taken && <button className="we-sketch-undo" type="button" onClick={() => {
        const { start, text } = action;
        setDraft(value => value.slice(0, start) + value.slice(start + text.length));
        take(null);
      }}>撤销选择 · {taken === 'return' ? '递出船票' : '收起船票'}</button>}
    </form>}
  </article>;
}

function People() {
  const [who, select] = useState(0);
  const [drafts, update] = useState(cast);
  const person = drafts[who];
  return <div className="we-sketch-people">
    <nav aria-label="雾港人物"><small>港务局 · 人事簿</small>
      {cast.map(({ name }, i) => <button key={name} aria-pressed={who === i} onClick={() => select(i)}>{name}</button>)}
    </nav>
    <section><h2>{person.name}</h2><p>{person.description}</p>
      {prompts.map(({ key, label }) => <div key={key}><h3><label htmlFor={key}>{label}</label></h3>
        <textarea id={key} rows={key === 'story' ? 5 : 3} value={person[key]} onChange={e => update(drafts.map((entry, i) => i === who ? { ...entry, [key]: e.target.value } : entry))} />
      </div>)}
    </section>
  </div>;
}

function Current({ page }) {
  if (page === '人物') return <CardBasicForm nameField={{ label: '名称' }} prompts={prompts} form={{ ...cast[0], prompts: cast[0], setName: noop, setDescription: noop, setPrompt: noop }} />;
  if (page === '书架') return <div className="we-design-lab__worlds we-design-lab__desk">
    <WorldsGrid worlds={worlds} onReorderEnd={noop} actionsOpenId={null} setActionsOpenId={noop} setDeletingWorld={noop} handleExportWorld={noop} handleEnterWorld={noop} setLitWorld={noop} />
  </div>;
  return <div className="we-message-list">{turns.map((content, i) => <MessageItem key={i}
    message={{ id: `preview-${i}`, content, role: i === 1 ? 'user' : 'assistant', created_at: '2026-01-01T12:00:00Z' }}
    character={{ name: cast[0].name }} persona={{ name: '玩家' }} onEdit={noop} onRegenerate={noop} onEditAssistant={noop} onDelete={noop} />)}</div>;
}

export default function ReadingTab({ startImmersive = false }) {
  const [page, open] = useState('书架');
  const [compare, toggle] = useState(false);
  const [immersive, immerse] = useState(startImmersive);
  const modal = useRef(null);
  useEffect(() => {
    const element = modal.current;
    if (immersive && element.showModal) element.showModal();
    else element.open = true;
    return () => {
      if (element.close) element.close();
      else element.open = false;
    };
  }, [immersive]);
  return <dialog ref={modal} className="we-sketch-review" data-compare={compare} data-immersive={immersive} onCancel={() => immerse(false)} aria-label="雾港体验样稿">
    <div className="we-design-lab__chips">
      <button className="we-design-lab__chip" onClick={() => { toggle(false); immerse(!immersive); }}>{immersive ? '返回实验室' : '沉浸预览'}</button>
      {!immersive && ['书架', '试读', '人物'].map(key => <button className="we-design-lab__chip" key={key} aria-pressed={key === page} onClick={() => open(key)}>{key}</button>)}
      {!immersive && <button className="we-design-lab__chip" aria-pressed={compare} onClick={() => toggle(!compare)}>对照现状</button>}
    </div>
    <p className="we-design-lab__hint">雾港体验样稿 · 点击正文可改写，离开预览后不保存。</p>
    <Compare name={page} now={compare ? <Current page={page} /> : null} sketch={
      <div className="we-sketch-edition" data-scene={page}>
        <div aria-hidden="true" className="we-sketch-painting" />
        <div hidden={page !== '书架'}><Shelf open={open} /></div>
        <div hidden={page !== '试读'}><Manuscript open={open} /></div>
        <div hidden={page !== '人物'}><button className="we-sketch-back" onClick={() => open('试读')}>合上人事簿</button><People /></div>
      </div>
    } />
  </dialog>;
}
