import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getWorlds: vi.fn(), getCharactersByWorld: vi.fn(), getWorldTimeline: vi.fn(), reduced: true }));
vi.mock('../../../core/api/worlds.js', () => ({ getWorlds: api.getWorlds }));
vi.mock('../../../core/api/characters.js', () => ({ getCharactersByWorld: api.getCharactersByWorld }));
vi.mock('../../../core/api/sessions.js', () => ({ getWorldTimeline: api.getWorldTimeline }));
vi.mock('framer-motion', async (original) => ({ ...(await original()), useReducedMotion: () => api.reduced }));

const { default: FilmStage } = await import('../sketch/film/FilmStage.jsx');
const { focusFromPixels, panFor } = await import('../sketch/film/picture.js');

const worlds = [
  { id: 'a', name: '甲世界', description: '甲的简介', cover_path: null },
  { id: 'b', name: '乙世界', description: '', cover_path: null },
];

describe('电影样片', () => {
  beforeEach(() => {
    api.reduced = true;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    api.getWorlds.mockResolvedValue(worlds);
    api.getCharactersByWorld.mockResolvedValue([{ id: 'c', name: '阿青', description: '守夜人' }]);
    api.getWorldTimeline.mockResolvedValue([{ id: 's', title: '第一夜' }]);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function enterWorld(name = '乙世界') {
    fireEvent.click(await screen.findByRole('button', { name }));
    return screen.findByRole('button', { name: '继续写' });
  }

  it('从书架走进世界，再从人物开始写；Esc 逐层退回，最后才关闭', async () => {
    const onExit = vi.fn();
    render(<FilmStage onExit={onExit} />);
    await enterWorld();
    const stage = screen.getByRole('dialog');
    expect(screen.getByRole('heading', { name: '乙世界' })).toBeInTheDocument();
    expect(screen.getByText('上次写到「第一夜」')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /阿青/ }));
    expect(stage).toHaveAttribute('data-scene', 'story');
    expect(screen.getByText(/阿青没有回头/)).toBeInTheDocument();

    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(stage).toHaveAttribute('data-scene', 'world');
    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(stage).toHaveAttribute('data-scene', 'shelf');
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.keyDown(stage, { key: 'Escape' });
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('故事推进时天色变深；自己写的话也会得到回应', async () => {
    render(<FilmStage onExit={() => {}} />);
    fireEvent.click(await enterWorld());
    fireEvent.click(screen.getByRole('button', { name: '坐下，听下去' }));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-hour', '1');
    expect(screen.queryByRole('button', { name: '坐下，听下去' })).toBeNull();
    fireEvent.change(screen.getByLabelText('写下你要做的事'), { target: { value: '我把灯吹灭。' } });
    fireEvent.click(screen.getByRole('button', { name: '写入' }));
    expect(screen.getByText('我把灯吹灭。')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-hour', '2');
  });

  it.each([[0.95, '掷出 20，成了'], [0, '掷出 1，没成']])('看运气的选项给出点数和结果（随机数 %s）', async (random, text) => {
    render(<FilmStage onExit={() => {}} />);
    fireEvent.click(await enterWorld());
    vi.spyOn(Math, 'random').mockReturnValue(random);
    fireEvent.click(screen.getByRole('button', { name: /把信抽走/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('开启动效时画框先铺满再收拢；掷骰途中退出不会把画面卡在全屏', async () => {
    api.reduced = false;
    render(<FilmStage onExit={() => {}} />);
    const card = await screen.findByRole('button', { name: '乙世界' });
    vi.useFakeTimers();
    fireEvent.click(card);
    const stage = screen.getByRole('dialog');
    expect(stage).toHaveAttribute('data-scene', 'opening');
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(stage).toHaveAttribute('data-scene', 'world');
    fireEvent.click(screen.getByRole('button', { name: '继续写' }));
    fireEvent.click(screen.getByRole('button', { name: /把信抽走/ }));
    expect(stage).toHaveAttribute('data-frame', 'full');
    fireEvent.keyDown(stage, { key: 'Escape' });
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(stage).toHaveAttribute('data-frame', 'world');
  });

  it('焦点落在页面上时 Esc 仍然有效；拼音候选窗里的 Esc 不退出故事', async () => {
    render(<FilmStage onExit={() => {}} />);
    fireEvent.click(await enterWorld());
    const stage = screen.getByRole('dialog');
    fireEvent.keyDown(screen.getByLabelText('写下你要做的事'), { key: 'Escape', isComposing: true });
    expect(stage).toHaveAttribute('data-scene', 'story');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(stage).toHaveAttribute('data-scene', 'world');
  });

  it('人物没读出来时不说成没有人物；还没读完时不会用错名字开始', async () => {
    let fail;
    api.getCharactersByWorld.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    render(<FilmStage onExit={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: '乙世界' }));
    fireEvent.click(await screen.findByRole('button', { name: '开始写' }));
    expect(screen.getByRole('dialog')).toHaveAttribute('data-scene', 'world');
    await act(async () => fail(new Error('500')));
    expect(await screen.findByText('人物没有读出来，也可以直接开始。')).toBeInTheDocument();
    expect(screen.queryByText(/还没有人物/)).toBeNull();
  });

  it('读不到世界时换成示例并说明', async () => {
    api.getWorlds.mockRejectedValue(new Error('offline'));
    render(<FilmStage onExit={() => {}} />);
    await waitFor(() => expect(screen.getByText('没有读到你的世界，正在用示例')).toBeInTheDocument());
  });
});

describe('样片构图', () => {
  it('没有肤色时取正中', () => {
    expect(focusFromPixels(new Uint8ClampedArray(64 * 40 * 4))).toBe(0.5);
  });
  it('肤色和明暗变化同时出现的地方才算人物，平整的晚霞不算', () => {
    const width = 64;
    const data = new Uint8ClampedArray(width * 40 * 4);
    for (let i = 0; i < width * 40; i += 1) {
      const x = i % width;
      const sunset = x < 24;
      const face = x >= 40 && x < 48 && i < width * 16;
      if (sunset || (face && (x + Math.floor(i / width)) % 2)) data.set([220, 170, 140, 255], i * 4);
    }
    expect(focusFromPixels(data)).toBeGreaterThan(0.6);
    expect(focusFromPixels(data)).toBeLessThan(0.76);
  });
  it('横移不露出画面边缘', () => {
    expect(panFor(0, 1000, 400)).toBe(0);
    expect(panFor(1, 1000, 400)).toBe(-600);
    expect(panFor(0.5, 1000, 400)).toBe(-300);
  });
});
