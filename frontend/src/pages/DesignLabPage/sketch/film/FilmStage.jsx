import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Story from './Story.jsx';
import { panFor } from './picture.js';
import { HOURS } from './story.js';
import { useFilm } from './useFilm.js';

const NARROW = 760;
const COLUMN = 0.42;

function useViewport() {
  const read = () => ({ width: window.innerWidth, narrow: window.innerWidth <= NARROW });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const update = () => setSize(read());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return size;
}

function Reel({ worlds, shots, current, onSelect, onEnter }) {
  return (
    <ul
      className="we-sketch-film__reel"
      aria-label="选择世界"
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
      }}
    >
      {worlds.map((world) => (
        <li key={world.id}>
          <button
            type="button"
            aria-current={world.id === current.id}
            onPointerEnter={(event) => { if (event.pointerType === 'mouse') onSelect(world); }}
            onFocus={() => onSelect(world)}
            onClick={() => onEnter(world)}
          >
            <span className="we-sketch-film__frame">{shots[world.id]?.src && <img src={shots[world.id].src} alt="" />}</span>
            {world.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Cast({ detail, onStart }) {
  const cast = detail?.cast;
  return (
    <>
      <div className="we-sketch-film__resume">
        <button type="button" className="we-sketch-film__go" data-film-focus onClick={() => onStart()}>
          {detail?.started ? '继续写' : '开始写'}
        </button>
        {detail?.latest && <p>上次写到「{detail.latest}」</p>}
      </div>
      {cast?.length > 0 && (
        <ul className="we-sketch-film__cast" aria-label="人物">
          {cast.map((person) => (
            <li key={person.id ?? person.name}>
              <button type="button" onClick={() => onStart(person.name)}>
                <strong>{person.name}</strong>
                <span>{person.description}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {cast?.length === 0 && <p className="we-sketch-film__empty">这个世界还没有人物，也可以直接开始。</p>}
      {cast === null && <p className="we-sketch-film__empty">人物没有读出来，也可以直接开始。</p>}
    </>
  );
}

function Picture({ worlds, shots, current }) {
  return (
    <div className="we-sketch-film__picture" aria-hidden="true">
      <div className="we-sketch-film__camera">
        {worlds?.map((item) => shots[item.id]?.src && (
          <img
            key={item.id}
            src={shots[item.id].src}
            alt=""
            data-on={item.id === current.id}
            style={{ objectPosition: `${shots[item.id].focus * 100}% 30%` }}
          />
        ))}
      </div>
      <div className="we-sketch-film__dusk" />
      <div className="we-sketch-film__shade" />
    </div>
  );
}

function Nav({ scene, world, sample, onBack }) {
  const label = { shelf: '关闭样片', story: `返回「${world?.name}」` }[scene] ?? '所有世界';
  return (
    <nav className="we-sketch-film__nav" aria-label="位置">
      <button type="button" onClick={onBack}>{label}</button>
      {sample && <span>没有读到你的世界，正在用示例</span>}
    </nav>
  );
}

const FOCUS_TARGET = { shelf: '[aria-current="true"]', world: '[data-film-focus]', story: '.we-sketch-film__story' };

// 打开、关闭对话框，换场时把焦点放到该场的主要控件上。用 layout effect：关闭要赶在节点移除之前，焦点才会回到打开它的按钮
function useDialog(scene, worlds) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element.showModal) element.showModal();
    else element.open = true;
    return () => { if (element.close) element.close(); else element.open = false; };
  }, []);
  useLayoutEffect(() => {
    if (FOCUS_TARGET[scene]) dialog.current.querySelector(FOCUS_TARGET[scene])?.focus({ preventScroll: true });
  }, [scene, worlds]);
  return dialog;
}

// 换场时焦点可能暂时落在 body 上，所以挂在 window；拼音候选窗里的 Esc 不算
function useEscape(onEscape) {
  const latest = useRef(onEscape);
  useLayoutEffect(() => { latest.current = onEscape; });
  useEffect(() => {
    const listen = (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
}

function Bands({ film }) {
  const { scene, world, worlds, shots, detail } = film;
  return (
    <>
      <div className="we-sketch-film__band" data-on={scene === 'shelf'} inert={scene !== 'shelf'}>
        <Reel worlds={worlds} shots={shots} current={world} onSelect={film.select} onEnter={film.enter} />
      </div>
      <div className="we-sketch-film__band we-sketch-film__band--world" data-on={scene === 'world'} inert={scene !== 'world'}>
        <Cast detail={detail} onStart={film.start} />
      </div>
    </>
  );
}

function Title({ world, scene }) {
  return (
    <header className="we-sketch-film__title" inert={scene === 'story'}>
      <h1>{world.name}</h1>
      <p>{world.description}</p>
    </header>
  );
}

function StoryScene({ film }) {
  const { world, hour, fate } = film;
  return (
    <>
      <p className="we-sketch-film__hour" data-off={!!fate}>{world.name}，{HOURS[hour]}</p>
      <Story name={film.lead} reduced={film.reduced} hidden={!!fate} onAdvance={film.advance} onFate={film.setFate} />
    </>
  );
}

function Fate({ fate }) {
  return (
    <div className="we-sketch-film__fate" role="status" data-on={!!fate}>
      {fate?.roll && <b>{fate.roll}</b>}
      {fate && <span>{fate.text}</span>}
    </div>
  );
}

// 画框收成侧栏时，镜头横移到人物身上
function useFraming({ scene, fate, shot }) {
  const { width, narrow } = useViewport();
  const column = scene === 'story' && !fate && !narrow && shot;
  const pan = column ? panFor(shot.focus, width, width * COLUMN) : 0;
  return { '--film-light': shot?.accent, '--film-pan': `${pan}px`, '--film-column': `${COLUMN * 100}%` };
}

export default function FilmStage({ onExit }) {
  const film = useFilm(onExit);
  const { worlds, world, scene, fate } = film;
  const framing = useFraming(film);
  const dialog = useDialog(scene, worlds);
  useEscape(film.back);

  return (
    <dialog
      ref={dialog}
      className="we-sketch-film"
      aria-label="电影样片"
      data-scene={scene}
      data-frame={fate ? 'full' : scene}
      data-hour={film.hour}
      style={framing}
      onKeyDown={(event) => { event.currentTarget.dataset.keys = 'true'; }}
      onPointerMove={(event) => { event.currentTarget.dataset.keys = 'false'; }}
      onPointerDown={film.skipOpening}
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => { if (!event.currentTarget.open) onExit(); }}
    >
      <Picture worlds={worlds} shots={film.shots} current={world} />
      <Nav scene={scene} world={world} sample={film.sample} onBack={film.back} />
      {world && <Title world={world} scene={scene} />}
      {world && <Bands film={film} />}
      {scene === 'story' && <StoryScene film={film} />}
      <Fate fate={fate} />
    </dialog>
  );
}
