import { useEffect, useRef, useState } from 'react';
import Compare from './Compare.jsx';
import WorldsGrid from '../../WorldsPage/WorldsGrid.jsx';
import MessageItem from '../../../components/chat/MessageItem.jsx';
import CardBasicForm from '../../../components/card-edit/CardBasicForm.jsx';
import { WORLDS } from '../demos/fixtures.js';
import { samples } from './worldSamples.js';

const noop = () => {};
const worlds = samples.map(({ id, name, intro, cast }) => ({
  ...WORLDS[0], id, name, description: intro, character_count: cast.length,
  cast: cast.map((person, i) => ({ ...person, id: id + i })),
}));
const prompts = [{ key: 'story', label: '人物背景' }, { key: 'voice', label: '说话方式' }];

function Shelf({ world, open, failed, onFailure }) {
  return <div className="we-sketch-arrival">
    <small>{world.place}</small>
    <h2>{world.lettering && !failed ? <img src={world.lettering} alt={world.name} onError={onFailure} /> : world.name}</h2>
    <p>{world.intro}</p>
    <button onClick={() => open('试读')}>{world.enter}</button>
  </div>;
}

function Manuscript({ world, open }) {
  const [lines, setLines] = useState(world.turns);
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
    <header><button onClick={() => open('书架')}>‹ {world.name}</button><button onClick={() => open('人物')}>人物资料</button></header>
    <small>{world.scene}</small>
    {lines.map((line, i) => editing === i
      ? <form key={i} onSubmit={(event) => {
          event.preventDefault();
          const value = event.currentTarget.elements.passage.value.trim();
          if (value) { setLines(lines.map((text, j) => i === j ? value : text)); edit(null); }
        }}>
          <textarea aria-label="修改段落" name="passage" defaultValue={line} rows={6} />
          <button>完成</button> <button type="button" onClick={() => edit(null)}>取消</button>
        </form>
      : <button key={i} className="we-sketch-passage" data-player={i === 1 || i > 2} disabled={editing !== null || (!!choice && i === lines.length - 1)} onClick={() => edit(i)} title={choice && i === lines.length - 1 ? '回到选择之前即可改写' : '点击修改段落'}>
          {line}<span aria-hidden="true">编辑</span>
        </button>)}
    {!choice && <details className="we-sketch-clue">
      <summary>{world.clue}</summary>
      <p>{world.discovery}</p>
      {world.artifact && <div className="we-sketch-artifact" role="group" aria-label={world.artifact[0]}>
        <strong>{world.artifact[0]}</strong><span>{world.artifact[1]}</span><small>{world.artifact[2]}</small>
      </div>}
      {world.choices.map(([label, text], i) => <button key={label} onClick={() => prepare(i + 1, text)} disabled={!!taken}>{label}</button>)}
    </details>}
    {choice && <div className="we-sketch-outcome" tabIndex={-1} ref={result}>
      <p>{world.choices[choice - 1][2]}</p>
      <button disabled={editing !== null} onClick={() => { choose(null); take(null); setLines(lines.slice(0, -1)); }}>{world.rewind || '回到选择之前'}</button>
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
      }}>撤销选择 · {world.choices[taken - 1][0]}</button>}
    </form>}
  </article>;
}

function People({ world, open, paper }) {
  const { cast } = world;
  const [who, select] = useState(0);
  const [drafts, update] = useState(cast);
  const person = drafts[who];
  return <div className="we-sketch-people" data-texture={!!paper}>
    <nav aria-label="人物名单"><button className="we-sketch-back" onClick={() => open('试读')}>‹ 返回对话</button><small>{world.name}</small>
      {cast.map(({ name }, i) => <button key={name} aria-pressed={who === i} onClick={() => select(i)}>{name}</button>)}
    </nav>
    <section><h2>{person.name}</h2><p>{person.description}</p>
      {prompts.map(({ key, label }) => <div key={key}><h3><label htmlFor={world.id + key}>{label}</label></h3>
        <textarea id={world.id + key} rows={key === 'story' ? 5 : 3} value={person[key]} onChange={e => update(drafts.map((entry, i) => i === who ? { ...entry, [key]: e.target.value } : entry))} />
      </div>)}
    </section>
  </div>;
}

function Current({ page, world }) {
  const { cast, turns } = world;
  if (page === '人物') return <CardBasicForm nameField={{ label: '名称' }} prompts={prompts} form={{ ...cast[0], prompts: cast[0], setName: noop, setDescription: noop, setPrompt: noop }} />;
  if (page === '书架') return <div className="we-design-lab__worlds we-design-lab__desk">
    <WorldsGrid worlds={worlds} onReorderEnd={noop} actionsOpenId={null} setActionsOpenId={noop} setDeletingWorld={noop} handleExportWorld={noop} handleEnterWorld={noop} setLitWorld={noop} />
  </div>;
  return <div className="we-message-list">{turns.map((content, i) => <MessageItem key={i}
    message={{ id: `preview-${i}`, content, role: i === 1 ? 'user' : 'assistant', created_at: '2026-01-01T12:00:00Z' }}
    character={{ name: cast[0].name }} persona={{ name: '玩家' }} onEdit={noop} onRegenerate={noop} onEditAssistant={noop} onDelete={noop} />)}</div>;
}

function Scene({ world, open, page, settings }) {
  const [failed, markFailedUrls] = useState([]);
  const entry = page === '书架';
  const art = [!entry && world.backdrop, world.cover, world.portrait].find(url => url && !failed.includes(url));
  const visible = settings.art && art;
  const media = !visible ? 'none' : world.portrait === art ? 'portrait' : entry ? 'cover' : 'side';
  const paper = settings.art && world.paper;
  const logo = entry && settings.art && !failed.includes(world.lettering);
  return <div className="we-sketch-edition" data-scene={page} data-media={media}
    data-type={world.type} data-palette={world.palette} data-focus={settings.focus}
    style={{ '--mark': world.accent, '--size': settings.size + 'px', '--paper': paper ? 'url("' + paper + '")' : 'none' }}>
    <div aria-hidden="true" className="we-sketch-painting">
      {visible && <img key={art} src={art} alt="" onError={() => markFailedUrls(list => [...list, art])} />}
    </div>
    <div hidden={!entry} className="we-sketch-scroll"><Shelf world={world} open={open}
      failed={!logo} onFailure={() => markFailedUrls(list => [...list, world.lettering])} /></div>
    <div hidden={page !== '试读'} className="we-sketch-scroll"><Manuscript world={world} open={open} /></div>
    <div hidden={page !== '人物'} className="we-sketch-scroll"><People world={world} open={open} paper={paper} /></div>
  </div>;
}

function Tools({ settings, update, world, close }) {
  return <section className="we-sketch-tools" aria-label="阅读工具">
    <header>阅读工具<button onClick={close}>收起</button></header>
    <label>正文大小 <output>{settings.size} px</output>
      <input type="range" aria-label="正文字号" min="16" max="25" value={settings.size} onChange={e => update({ ...settings, size: Number(e.target.value) })} />
    </label>
    <label><input type="checkbox" checked={settings.art} onChange={e => update({ ...settings, art: e.target.checked })} /> 显示世界素材</label>
    <label><input type="checkbox" checked={settings.focus} onChange={e => update({ ...settings, focus: e.target.checked })} /> 对话时隐藏背景，正文居中</label>
    <p>点击正文可改写。选择剧情分支后点「写入」查看结果。自由输入只记录在本页，不调用模型。</p>
    {world.credit && <p><a href={world.source} target="_blank" rel="noreferrer">{world.credit}</a> · <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">许可</a></p>}
  </section>;
}

export default function ReadingTab({ startImmersive = false, startWorld = 'harbor' }) {
  const [page, open] = useState('书架');
  const [world, select] = useState(() => samples.find(item => item.id === startWorld) || samples[0]);
  const [visited, visit] = useState([world]);
  const [compare, toggle] = useState(false);
  const [immersive, immerse] = useState(startImmersive);
  const [tools, showTools] = useState(false);
  const [settings, update] = useState({ size: 18, art: true, focus: false });
  const modal = useRef(null);
  const trigger = useRef(null);
  function closeTools() {
    showTools(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    const element = modal.current;
    if (immersive && element.showModal) element.showModal();
    else element.open = true;
    return () => {
      if (element.close) element.close();
      else element.open = false;
    };
  }, [immersive]);
  return <dialog ref={modal} className="we-sketch-review" data-compare={compare} data-immersive={immersive}
    data-palette={world.palette} onCancel={event => {
      if (tools) { event.preventDefault(); closeTools(); }
      else immerse(false);
    }} aria-label="跨世界体验样稿">
    <div className="we-sketch-controls">
      <div className="we-sketch-bar" role="group" aria-label="预览控制">
        <select aria-label="切换世界" value={world.id} onChange={event => {
          const next = samples.find(item => item.id === event.target.value);
          if (!visited.includes(next)) visit([...visited, next]);
          select(next);
          showTools(false);
        }}>{samples.map(item => <option value={item.id} key={item.id}>{item.genre}</option>)}</select>
        {!immersive && ['书架', '试读', '人物'].map(key => <button key={key} aria-pressed={key === page} onClick={() => open(key)}>{key}</button>)}
        {!immersive && <button aria-pressed={compare} onClick={() => toggle(!compare)}>对照现状</button>}
        <button ref={trigger} aria-expanded={tools} onClick={() => showTools(!tools)}>阅读工具</button>
        <button onClick={() => { toggle(false); showTools(false); immerse(!immersive); }}>{immersive ? '返回实验室' : '沉浸预览'}</button>
      </div>
      {tools && <Tools world={world} settings={settings} update={update} close={closeTools} />}
    </div>
    <Compare name={page} now={compare ? <Current key={world.id} world={world} page={page} /> : null} sketch={
      visited.map(item => <div key={item.id} hidden={item !== world} inert={item !== world}>
        <Scene world={item} page={page} open={open} settings={settings} />
      </div>)
    } />
  </dialog>;
}
