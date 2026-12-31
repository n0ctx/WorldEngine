/* 样片的数据与流程：只读地取世界、人物和画面，管理走到哪一场。 */
import { useEffect, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { getCharactersByWorld } from '../../../../core/api/characters.js';
import { getWorldTimeline } from '../../../../core/api/sessions.js';
import { getWorlds } from '../../../../core/api/worlds.js';
import { samples } from '../worldSamples.js';
import { loadShot } from './picture.js';
import { HOURS } from './story.js';

const OPENING_MS = 1300;

const fallbackWorlds = samples.map((item) => ({
  id: item.id, name: item.name, description: item.intro, cover_path: item.portrait ?? item.cover ?? null, cast: item.cast,
}));

function useWorlds() {
  const [state, setState] = useState({ worlds: null, sample: false });
  useEffect(() => {
    let cancelled = false;
    getWorlds()
      .then((list) => (list.length ? { worlds: list, sample: false } : { worlds: fallbackWorlds, sample: true }))
      .catch(() => ({ worlds: fallbackWorlds, sample: true }))
      .then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, []);
  return state;
}

function useShots(worlds) {
  const [shots, setShots] = useState({});
  useEffect(() => {
    let cancelled = false;
    for (const world of worlds ?? []) {
      loadShot(world).then((shot) => { if (!cancelled) setShots((all) => ({ ...all, [world.id]: shot })); });
    }
    return () => { cancelled = true; };
  }, [worlds]);
  return shots;
}

function useWorldDetail(world) {
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    if (!world) return undefined;
    let cancelled = false;
    Promise.all([
      world.cast ?? getCharactersByWorld(world.id).catch(() => null),
      world.cast ? [] : getWorldTimeline(world.id, 1).catch(() => []),
    ]).then(([cast, timeline]) => {
      if (!cancelled) setDetail({ id: world.id, cast, started: timeline.length > 0, latest: timeline[0]?.title || null });
    });
    return () => { cancelled = true; };
  }, [world]);
  return detail?.id === world?.id ? detail : null;
}

// 走到哪一场、选了哪个世界，以及场与场之间怎么走
export function useFilm(onExit) {
  const reduced = !!useReducedMotion();
  const { worlds, sample } = useWorlds();
  const shots = useShots(worlds);
  const [scene, setScene] = useState('shelf');
  const [selected, setSelected] = useState(null);
  const [lead, setLead] = useState(null);
  const [hour, setHour] = useState(0);
  const [fate, setFate] = useState(null);

  const world = selected ?? worlds?.[0] ?? null;
  const detail = useWorldDetail(world);
  const shot = shots[world?.id];

  // 开场：画面先占满整块屏幕，再收成世界页的画框
  useEffect(() => {
    if (scene !== 'opening') return undefined;
    const timer = setTimeout(() => setScene('world'), OPENING_MS);
    return () => clearTimeout(timer);
  }, [scene]);

  function enter(next) {
    setSelected(next);
    setScene(reduced ? 'world' : 'opening');
  }
  function start(name) {
    if (!detail) return;
    setLead(name ?? detail.cast?.[0]?.name ?? '那个人');
    setHour(0);
    setScene('story');
  }
  function back() {
    setFate(null);
    if (scene === 'story') { setHour(0); setScene('world'); } else if (scene === 'shelf') onExit();
    else setScene('shelf');
  }
  return {
    worlds, sample, shots, world, detail, shot, scene, lead, hour, fate, setFate,
    select: setSelected, enter, start, back,
    advance: () => setHour((value) => Math.min(value + 1, HOURS.length - 1)),
    skipOpening: () => { if (scene === 'opening') setScene('world'); },
    reduced,
  };
}
