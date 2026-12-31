/**
 * 开发用设计实验室（/dev/design，仅 import.meta.env.DEV 注册路由）：
 * 顶部统一切换主题、动效与世界强调色（只是预览），下面分页看真实组件。
 * 这里的切换只是临时预览，不写配置；离开本页时恢复设置里选的主题和动效。
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { getConfig } from '../../core/api/config.js';
import { DEFAULT_THEME_ID, VISUAL_THEMES, applyThemeCss, applyVisualTheme } from '../../core/visual/visualThemes.js';
import { useMotion } from '../../core/hooks/useMotion.js';
import { MOTION_PACKS, setMotionPack } from '../../core/motion/motionPack.js';
import { DRAFTS } from './drafts.js';
import './lab.css';
import './sketch/sketch.css';
import GraphicsTab from './GraphicsTab.jsx';
import FilmTab from './sketch/film/FilmTab.jsx';
import MotionTab from './MotionTab.jsx';
import ReadingTab from './sketch/ReadingTab.jsx';
import VisualTab from './VisualTab.jsx';

const ACCENTS = [
  { name: '无限轮回', color: '#c9a063' },
  { name: '凡人修仙', color: '#7f9cff' },
  { name: '丧尸末日', color: '#d2583c' },
  { name: '纯爱', color: '#d46bb3' },
];

const TABS = [
  { key: 'film', label: '电影样片', Content: FilmTab },
  { key: 'reading', label: '新版试读', Content: ReadingTab },
  { key: 'motion', label: '动效', Content: MotionTab },
  { key: 'visual', label: '视觉', Content: VisualTab },
  { key: 'graphics', label: '图形', Content: GraphicsTab },
];

function ChipGroup({ label, items, isActive, onSelect }) {
  return (
    <div className="we-design-lab__chips" role="group" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className="we-design-lab__chip"
          aria-pressed={isActive(item)}
          onClick={() => onSelect(item)}
        >
          {item.swatch && <span className="we-design-lab__swatch" style={{ '--swatch': item.swatch }} />}
          {item.label}
        </button>
      ))}
    </div>
  );
}

function subscribeEntry(notify) {
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  return () => {
    window.removeEventListener('hashchange', notify);
    window.removeEventListener('popstate', notify);
  };
}

function readEntry() {
  return new URLSearchParams(window.location.search).get('preview') || window.location.hash.slice(1);
}

export default function DesignLabPage() {
  const entry = useSyncExternalStore(subscribeEntry, readEntry);
  return <LabSession key={entry} entry={entry} />;
}

function LabSession({ entry }) {
  const { reduced, pack } = useMotion();
  const [tab, setTab] = useState(() => {
    if (entry === 'film') return 'film';
    return ['reading', 'harbor', 'foglight', 'worlds'].includes(entry) ? 'reading' : 'motion';
  });
  const [accent, setAccent] = useState(ACCENTS[0].color);
  const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);

  // 离开时等配置读到再恢复：开发期 StrictMode 挂载后立即卸载一次，此时配置还没到，不能先套默认值
  useEffect(() => {
    const configured = getConfig()
      .then((config) => ({ theme: config.ui?.theme || DEFAULT_THEME_ID, motion: config.ui?.motion }))
      .catch(() => ({ theme: DEFAULT_THEME_ID, motion: undefined }));
    let cancelled = false;
    configured.then(({ theme }) => {
      if (!cancelled) setThemeId(theme);
    });
    return () => {
      cancelled = true;
      configured.then(({ theme, motion }) => {
        setMotionPack(motion);
        applyVisualTheme(theme);
      });
    };
  }, []);

  // 草稿主题：文件内容变了（热更新）或换了草稿都重新套用
  const draft = DRAFTS.find((item) => item.key === themeId);
  useEffect(() => {
    if (draft) applyThemeCss(draft.css, draft.key);
  }, [draft]);

  function previewTheme(id) {
    setThemeId(id);
    if (!DRAFTS.some((item) => item.key === id)) applyVisualTheme(id);
  }

  const { Content } = TABS.find((item) => item.key === tab);

  return (
    <div className="we-design-lab we-accent-scope" style={{ '--we-color-accent': accent }}>
      <header className="we-design-lab__header">
        <h1 className="we-design-lab__title">设计实验室</h1>
        <p className="we-design-lab__hint">
          {reduced ? '系统已开启“减少动态效果”：只显示静态结果。' : '这里的切换只是临时预览，离开本页后回到设置里选的主题和动效。'}
        </p>
        <ChipGroup
          label="分页"
          items={TABS}
          isActive={(item) => tab === item.key}
          onSelect={(item) => setTab(item.key)}
        />
        <ChipGroup
          label="主题"
          items={[...VISUAL_THEMES.map((item) => ({ key: item.id, label: item.name })), ...DRAFTS.map((item) => ({ key: item.key, label: item.label }))]}
          isActive={(item) => themeId === item.key}
          onSelect={(item) => previewTheme(item.key)}
        />
        <ChipGroup
          label="动效"
          items={Object.values(MOTION_PACKS).map((item) => ({ key: item.id, label: item.name }))}
          isActive={(item) => pack.id === item.key}
          onSelect={(item) => setMotionPack(item.key)}
        />
        <ChipGroup
          label="世界强调色"
          items={ACCENTS.map((item) => ({ key: item.color, label: item.name, swatch: item.color }))}
          isActive={(item) => accent === item.key}
          onSelect={(item) => setAccent(item.key)}
        />
      </header>

      <Content startFilm={entry === 'film'} startImmersive={['harbor', 'foglight', 'worlds'].includes(entry)} startWorld={entry === 'worlds' ? 'everyday' : 'harbor'} />
    </div>
  );
}
