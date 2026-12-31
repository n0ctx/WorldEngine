import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  useParams: vi.fn(),
  useLocation: vi.fn(),
  navigate: vi.fn(),
  getCharactersByWorld: vi.fn(),
  deleteCharacter: vi.fn(),
  reorderCharacters: vi.fn(),
  getWorld: vi.fn(),
  updateWorld: vi.fn(),
  importCharacter: vi.fn(),
  importPersona: vi.fn(),
  readJsonFile: vi.fn(),
  listCharacterStateFields: vi.fn(),
  listPersonaStateFields: vi.fn(),
  listPersonas: vi.fn(),
  activatePersona: vi.fn(),
  deletePersona: vi.fn(),
  createPersona: vi.fn(),
  listWorldEntries: vi.fn(),
  listWorldStateFields: vi.fn(),
  getWorldTimeline: vi.fn(),
  getSessions: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  createWritingSession: vi.fn(),
  deleteWritingSession: vi.fn(),
  setCurrentCharacterId: vi.fn(),
  setCurrentSessionId: vi.fn(),
  setCurrentWritingSessionId: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useParams: mocks.useParams,
  useNavigate: () => mocks.navigate,
  useLocation: mocks.useLocation,
}));
vi.mock('../../src/core/api/characters', () => ({
  getCharactersByWorld: mocks.getCharactersByWorld,
  deleteCharacter: mocks.deleteCharacter,
  reorderCharacters: mocks.reorderCharacters,
}));
vi.mock('../../src/core/api/worlds', () => ({
  getWorld: mocks.getWorld,
  updateWorld: mocks.updateWorld,
}));
vi.mock('../../src/core/api/import-export', () => ({
  importCharacter: mocks.importCharacter,
  importPersona: mocks.importPersona,
  readJsonFile: mocks.readJsonFile,
}));
vi.mock('../../src/core/api/character-state-fields', () => ({
  listCharacterStateFields: mocks.listCharacterStateFields,
}));
vi.mock('../../src/core/api/persona-state-fields', () => ({
  listPersonaStateFields: mocks.listPersonaStateFields,
}));
vi.mock('../../src/core/api/personas', () => ({
  listPersonas: mocks.listPersonas,
  activatePersona: mocks.activatePersona,
  deletePersona: mocks.deletePersona,
  createPersona: mocks.createPersona,
  reorderPersonas: vi.fn(),
}));
vi.mock('../../src/core/api/prompt-entries', () => ({
  listWorldEntries: mocks.listWorldEntries,
}));
vi.mock('../../src/core/api/world-state-fields', () => ({
  listWorldStateFields: mocks.listWorldStateFields,
}));
vi.mock('../../src/core/api/sessions', () => ({
  getWorldTimeline: mocks.getWorldTimeline,
  getSessions: mocks.getSessions,
  createSession: mocks.createSession,
  deleteSession: mocks.deleteSession,
}));
vi.mock('../../src/core/api/writing-sessions', () => ({
  createWritingSession: mocks.createWritingSession,
  deleteWritingSession: mocks.deleteWritingSession,
}));
vi.mock('../../src/core/state/index', () => ({
  default: (selector) => selector({
    setCurrentCharacterId: mocks.setCurrentCharacterId,
    setCurrentSessionId: mocks.setCurrentSessionId,
    setCurrentWritingSessionId: mocks.setCurrentWritingSessionId,
  }),
}));
vi.mock('../../src/core/utils/logger.js', () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: mocks.logError,
  },
}));
vi.mock('../../src/components', () => ({
  ConfirmModal: ({ title, confirmText, onConfirm, onClose, message }) => (
    <div>
      <div>{title}</div>
      <div>{message}</div>
      <button onClick={onConfirm}>{confirmText}</button>
      <button onClick={onClose}>取消</button>
    </div>
  ),
  SortableList: ({ items, renderItem }) => <div>{items.map((item) => <div key={item.id}>{renderItem(item, {})}</div>)}</div>,
}));

import CharactersPage from '../../src/pages/CharactersPage/index.jsx';
import { useCharacterActions } from '../../src/pages/CharactersPage/hooks/useCharacterActions.js';

describe('CharactersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useParams.mockReturnValue({ worldId: 'world-1' });
    mocks.useLocation.mockReturnValue({ pathname: '/worlds/world-1', state: null });
    // 默认给一个「引导已完成」的成熟世界，避免每条既有用例都被引导页接管；
    // 引导本身的行为单独在下面的 describe 块里覆盖。
    mocks.getWorld.mockResolvedValue({
      id: 'world-1',
      description: '一个已经写好设定的世界',
      onboarding_dismissed: 0,
    });
    mocks.updateWorld.mockResolvedValue({});
    mocks.getCharactersByWorld.mockResolvedValue([{ id: 'char-1', name: '阿塔', description: '守夜人' }]);
    mocks.listPersonas.mockResolvedValue([{ id: 'persona-1', name: '旅者', description: '主角', is_active: 1 }]);
    mocks.listWorldEntries.mockResolvedValue([{ id: 'entry-1', title: '世界规则条目', trigger_type: 'always', token: 0, sort_order: 0 }]);
    mocks.listWorldStateFields.mockResolvedValue([{ field_key: 'hp' }, { field_key: 'mood' }]);
    mocks.getWorldTimeline.mockResolvedValue([]);
    mocks.getSessions.mockResolvedValue([{ id: 'sess-latest', character_id: 'char-1' }]);
    mocks.deleteCharacter.mockResolvedValue({});
    mocks.listCharacterStateFields.mockResolvedValue([{ field_key: 'hp' }]);
    mocks.listPersonaStateFields.mockResolvedValue([{ field_key: 'fame' }]);
    mocks.readJsonFile.mockResolvedValue({ character: { name: '新角色' }, character_state_values: [] });
    mocks.importCharacter.mockResolvedValue({});
  });

  it('渲染角色区、我扮演切换器与世界规则入口', async () => {
    render(<CharactersPage />);

    expect(await screen.findAllByText('阿塔')).toHaveLength(1);
    expect(screen.getAllByText('旅者')).toHaveLength(1);
    expect(screen.getByText('世界规则')).toBeInTheDocument();
    // 数字是滚动计数器：读屏读到的是完整数值，滚轮本身对读屏隐藏；
    // 状态字段数是世界 2 + 角色 1 + 玩家 1 的合计，与规则页概览同口径
    expect(screen.getByRole('button', { name: /1\s*条设定条目 · 4\s*个状态字段/ })).toBeInTheDocument();
  });

  it('顶部有世界封面横幅：名字与简介，没有封面时用场景画', async () => {
    mocks.getWorld.mockResolvedValue({ id: 'world-1', name: '雨夜拳场', description: '一个已经写好设定的世界', onboarding_dismissed: 0 });
    const { container } = render(<CharactersPage />);

    const lid = await screen.findByRole('heading', { level: 1, name: '雨夜拳场' });
    expect(lid.closest('.we-world-lid')).toHaveTextContent('一个已经写好设定的世界');
    expect(container.querySelector('.we-world-lid-art svg')).not.toBeNull();
  });

  it('角色排成竖版卡片网格：有头像时立绘铺满，没有头像时放一枚写首字的头像圆', async () => {
    mocks.getCharactersByWorld.mockResolvedValue([
      { id: 'char-1', name: '阿塔', description: '守夜人' },
      { id: 'char-2', name: '白鸦', description: '', avatar_path: 'avatars/b.png' },
    ]);
    const { container } = render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const cards = container.querySelectorAll('.we-character-grid .we-character-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('.we-character-card-art .we-avatar-circle')).toHaveTextContent('阿');
    expect(cards[1].querySelector('.we-character-card-portrait')).toHaveAttribute('src', '/api/uploads/avatars/b.png');
    expect(cards[1]).toHaveTextContent('为 白鸦 写一句简介');
  });

  it('拖动排序松手后先排好本地列表再保存；保存失败按服务端顺序重读', async () => {
    const setCharacters = vi.fn();
    const chars = [{ id: 'char-2' }, { id: 'char-1' }];
    const { result } = renderHook(() => useCharacterActions('world-1', setCharacters));

    mocks.reorderCharacters.mockResolvedValue({});
    await act(() => result.current.handleCharReorderEnd(chars));
    expect(setCharacters).toHaveBeenCalledWith(chars);
    expect(mocks.reorderCharacters).toHaveBeenCalledWith([{ id: 'char-2', sort_order: 0 }, { id: 'char-1', sort_order: 1 }]);

    mocks.reorderCharacters.mockRejectedValue(new Error('offline'));
    await act(() => result.current.handleCharReorderEnd(chars));
    expect(mocks.logError).toHaveBeenCalledWith('character.sort.save_failed', expect.any(Error), expect.any(Object));
    expect(setCharacters).toHaveBeenLastCalledWith([{ id: 'char-1', name: '阿塔', description: '守夜人' }]);
  });

  it('故事线为空时展示空态', async () => {
    render(<CharactersPage />);
    expect(await screen.findByText(/还没有故事线/)).toBeInTheDocument();
  });

  async function confirmCharacterDeletion() {
    fireEvent.click(await screen.findByLabelText('删除角色'));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
  }

  it('删除角色时弹确认框并调用删除', async () => {
    render(<CharactersPage />);
    await confirmCharacterDeletion();
    await waitFor(() => expect(mocks.deleteCharacter).toHaveBeenCalledWith('char-1'));
  });

  it('删除角色后移除已级联删除的对话，保留写作故事线', async () => {
    mocks.getWorld.mockResolvedValue({ id: 'world-1', onboarding_dismissed: 1 });
    mocks.getWorldTimeline.mockResolvedValue([
      { id: 'c', title: '待删除对话', mode: 'chat', character_id: 'char-1' },
      { id: 'w', title: '保留的写作', mode: 'writing' },
    ]);
    render(<CharactersPage />);
    await screen.findByText('待删除对话');
    await confirmCharacterDeletion();
    await waitFor(() => expect(screen.queryByText('待删除对话')).not.toBeInTheDocument());
    expect(await screen.findByText('保留的写作')).toBeInTheDocument();
  });

  it('删除当前玩家后换到接任玩家的写作故事线，不再显示被删除的正文', async () => {
    mocks.listPersonas.mockResolvedValueOnce([
      { id: 'p1', name: '原玩家', is_active: 1 }, { id: 'p2', name: '接任者', is_active: 0 },
    ]).mockResolvedValue([{ id: 'p2', name: '接任者', is_active: 1 }]);
    mocks.getWorldTimeline.mockResolvedValueOnce([{ id: 'w1', mode: 'writing', title: '旧玩家正文' }])
      .mockResolvedValue([{ id: 'w2', mode: 'writing', title: '接任者正文' }]);
    render(<CharactersPage />);
    await screen.findByText('旧玩家正文');
    fireEvent.click(screen.getByText('切换'));
    fireEvent.click(screen.getAllByLabelText('删除玩家卡')[0]);
    expect(screen.getByText(/同时删除该玩家的所有写作故事线/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByText('接任者正文')).toBeInTheDocument();
    expect(screen.queryByText('旧玩家正文')).not.toBeInTheDocument();
    expect(mocks.setCurrentWritingSessionId).toHaveBeenCalledWith(null);
  });

  it('导入角色卡时读取文件并刷新列表', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const fileInput = document.querySelector('input[type="file"][accept=".json,.wechar.json"]');
    const file = new File(['{}'], 'char.wechar.json', { type: 'application/json' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(mocks.readJsonFile).toHaveBeenCalled());
    await waitFor(() => expect(mocks.importCharacter).toHaveBeenCalledWith('world-1', expect.any(Object)));
  });

  it('角色卡可聚焦，Enter 键进入对话', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const card = document.querySelector('.we-character-card');
    expect(card).toHaveAttribute('role', 'button');
    expect(card).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(card, { key: 'Enter' });

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat'));
    expect(mocks.setCurrentCharacterId).toHaveBeenCalledWith('char-1');
  });

  it('点击角色卡：有会话时进入最近一条，不新建', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const card = document.querySelector('.we-character-card');
    fireEvent.mouseDown(card);
    fireEvent.click(card);

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat'));
    expect(mocks.getSessions).toHaveBeenCalledWith('char-1', 1);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('sess-latest');
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it('角色卡「新对话」：已有会话也另开一条并进入', async () => {
    mocks.createSession.mockResolvedValue({ id: 'sess-new', character_id: 'char-1' });
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    fireEvent.click(screen.getByLabelText('和这个角色开一段新对话'));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat'));
    expect(mocks.createSession).toHaveBeenCalledWith('char-1');
    expect(mocks.getSessions).not.toHaveBeenCalledWith('char-1', 1);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('sess-new');
  });

  it('点击角色卡：没有会话时新建一条并进入', async () => {
    mocks.getSessions.mockResolvedValue([]);
    mocks.createSession.mockResolvedValue({ id: 'sess-new', character_id: 'char-1' });
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const card = document.querySelector('.we-character-card');
    fireEvent.mouseDown(card);
    fireEvent.click(card);

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat'));
    expect(mocks.createSession).toHaveBeenCalledWith('char-1');
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('sess-new');
  });

  it('角色卡上 Space 键进入对话，内部按钮的按键不冒泡触发卡片', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('阿塔');

    const card = document.querySelector('.we-character-card');
    fireEvent.keyDown(card, { key: ' ' });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat'));

    mocks.navigate.mockClear();
    fireEvent.keyDown(screen.getByLabelText('编辑角色'), { key: 'Enter', bubbles: true });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('激活的玩家卡可聚焦，Enter 键进入写作页', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('旅者');
    // 「我扮演」默认是收起的切换器，玩家卡要展开后才挂载
    fireEvent.click(screen.getByRole('button', { name: '切换' }));

    const card = document.querySelector('.we-persona-card');
    expect(card).toHaveAttribute('role', 'button');
    expect(card).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(card, { key: 'Enter' });

    expect(mocks.setCurrentWritingSessionId).toHaveBeenCalledWith(null);
    expect(mocks.navigate).toHaveBeenCalledWith('/worlds/world-1/writing');
  });

  it('未激活的玩家卡不可聚焦，按键不触发跳转', async () => {
    mocks.listPersonas.mockResolvedValue([
      { id: 'persona-1', name: '旅者', description: '主角', is_active: 1 },
      { id: 'persona-2', name: '影子', description: '备用', is_active: 0 },
    ]);
    render(<CharactersPage />);
    await screen.findAllByText('旅者');
    fireEvent.click(screen.getByRole('button', { name: '切换' }));
    await screen.findAllByText('影子');

    const cards = document.querySelectorAll('.we-persona-card');
    const inactive = cards[1];
    expect(inactive).not.toHaveAttribute('role');
    expect(inactive).not.toHaveAttribute('tabindex');

    fireEvent.keyDown(inactive, { key: 'Enter' });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });


  it('故事线：显示继续上次卡片，点击对话条目跳转到对应角色的会话', async () => {
    mocks.getWorldTimeline.mockResolvedValue([
      { id: 'sess-chat-1', mode: 'chat', title: null, updated_at: 2000, character_id: 'char-1', last_message: '你好' },
      { id: 'sess-write-1', mode: 'writing', title: '写作标题', updated_at: 1000, character_id: null, last_message: '片段' },
    ]);
    render(<CharactersPage />);

    expect(await screen.findByText('继续上次')).toBeInTheDocument();
    expect(screen.getByText('与阿塔的对话')).toBeInTheDocument();
    expect(screen.getByText('写作标题')).toBeInTheDocument();

    fireEvent.click(screen.getByText('与阿塔的对话'));

    expect(mocks.setCurrentCharacterId).toHaveBeenCalledWith('char-1');
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('sess-chat-1');
    expect(mocks.navigate).toHaveBeenCalledWith('/characters/char-1/chat');
  });

  it('故事线：点击写作条目跳转到写作页并写入 session hint', async () => {
    mocks.getWorldTimeline.mockResolvedValue([
      { id: 'sess-write-1', mode: 'writing', title: '写作标题', updated_at: 1000, character_id: null, last_message: '片段' },
    ]);
    render(<CharactersPage />);

    fireEvent.click(await screen.findByText('写作标题'));

    expect(mocks.setCurrentWritingSessionId).toHaveBeenCalledWith('sess-write-1');
    expect(mocks.navigate).toHaveBeenCalledWith('/worlds/world-1/writing');
  });

  it('故事线：删除按钮弹确认框，确认后按模式调用删除接口并移出列表，不触发跳转', async () => {
    mocks.getWorldTimeline.mockResolvedValue([
      { id: 'sess-chat-1', mode: 'chat', title: null, updated_at: 2000, character_id: 'char-1', last_message: '你好' },
      { id: 'sess-write-1', mode: 'writing', title: '写作标题', updated_at: 1000, character_id: null, last_message: '片段' },
    ]);
    mocks.deleteSession.mockResolvedValue();
    mocks.deleteWritingSession.mockResolvedValue({});
    render(<CharactersPage />);
    await screen.findByText('写作标题');

    const [continueDelete, itemDelete] = screen.getAllByLabelText('删除故事线');
    fireEvent.keyDown(itemDelete, { key: 'Enter' });
    fireEvent.click(itemDelete);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByText('「写作标题」')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(mocks.deleteWritingSession).toHaveBeenCalledWith('world-1', 'sess-write-1'));
    await waitFor(() => expect(screen.queryByText('写作标题')).not.toBeInTheDocument());

    fireEvent.click(continueDelete);
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(mocks.deleteSession).toHaveBeenCalledWith('sess-chat-1'));
    expect(await screen.findByText(/还没有故事线/)).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('故事线：点击「+ 写作」创建写作会话并跳转', async () => {
    mocks.createWritingSession.mockResolvedValue({ id: 'sess-new' });
    render(<CharactersPage />);

    await screen.findByText(/还没有故事线/);
    fireEvent.click(screen.getByTitle('新建写作故事线'));

    await waitFor(() => expect(mocks.createWritingSession).toHaveBeenCalledWith('world-1'));
    expect(mocks.setCurrentWritingSessionId).toHaveBeenCalledWith('sess-new');
    expect(mocks.navigate).toHaveBeenCalledWith('/worlds/world-1/writing');
  });

  it('我扮演：点击「切换」展开玩家卡列表，可切回收起', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('旅者');

    fireEvent.click(screen.getByText('切换'));
    expect(screen.getByText('收起')).toBeInTheDocument();

    fireEvent.click(screen.getByText('收起'));
    expect(screen.getByText('切换')).toBeInTheDocument();
  });

  it('我扮演：收起状态直接点「编辑」进入当前玩家卡的编辑页', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('旅者');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));

    expect(mocks.navigate).toHaveBeenCalledWith(
      '/worlds/world-1/personas/persona-1/edit',
      expect.objectContaining({ state: expect.objectContaining({ backgroundLocation: expect.anything() }) }),
    );
  });

  it('我扮演：展开后的玩家卡不显示简介', async () => {
    render(<CharactersPage />);
    await screen.findAllByText('旅者');

    fireEvent.click(screen.getByRole('button', { name: '切换' }));

    expect(document.querySelector('.we-persona-card')).toBeInTheDocument();
    expect(screen.queryByText('主角')).not.toBeInTheDocument();
    expect(screen.queryByText('暂无简介')).not.toBeInTheDocument();
  });

  it('我扮演：激活另一张玩家卡后重新拉取故事线（写作会话按 persona 过滤，切换后必须刷新）', async () => {
    mocks.listPersonas.mockResolvedValue([
      { id: 'persona-1', name: '旅者', description: '主角', is_active: 1 },
      { id: 'persona-2', name: '影子', description: '备用', is_active: 0 },
    ]);
    mocks.activatePersona.mockResolvedValue([
      { id: 'persona-1', name: '旅者', description: '主角', is_active: 0 },
      { id: 'persona-2', name: '影子', description: '备用', is_active: 1 },
    ]);

    render(<CharactersPage />);
    await screen.findAllByText('旅者');
    expect(mocks.getWorldTimeline).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('切换'));
    fireEvent.click(screen.getByLabelText('切换到该玩家卡'));

    await waitFor(() => expect(mocks.activatePersona).toHaveBeenCalledWith('world-1', 'persona-2'));
    await waitFor(() => expect(mocks.getWorldTimeline).toHaveBeenCalledTimes(2));
  });

  it('世界规则入口卡点击后跳转到规则页', async () => {
    render(<CharactersPage />);
    await screen.findByRole('button', { name: /1\s*条设定条目 · 4\s*个状态字段/ });

    fireEvent.click(screen.getByText('这个世界的规则'));
    expect(mocks.navigate).toHaveBeenCalledWith('/worlds/world-1/rules');
  });

  describe('新世界搭建引导', () => {
    beforeEach(() => {
      // 全空世界：两步全部未完成
      mocks.getWorld.mockResolvedValue({ id: 'world-1', description: '', onboarding_dismissed: 0 });
      mocks.getCharactersByWorld.mockResolvedValue([]);
      mocks.listWorldEntries.mockResolvedValue([]);
      mocks.listWorldStateFields.mockResolvedValue([]);
    });

    it('两步全未完成时展示引导，且两步都标记为未完成', async () => {
      render(<CharactersPage />);

      expect(await screen.findByText('先做这两件事，这个世界就活了')).toBeInTheDocument();
      expect(screen.getByText('写下这个世界的前提')).toBeInTheDocument();
      expect(screen.getByText('加一个角色')).toBeInTheDocument();
      expect(document.querySelectorAll('.we-onboarding-step')).toHaveLength(2);
      expect(document.querySelectorAll('.we-onboarding-step[data-state="checked"]')).toHaveLength(0);
      // 引导接管页面时，右栏的正常空态不应该再渲染
      expect(screen.queryByText('世界规则')).not.toBeInTheDocument();
    });

    it('只写了世界简介不算写下世界前提：简介不进提示词', async () => {
      mocks.getWorld.mockResolvedValue({ id: 'world-1', description: '这里没有魔法', onboarding_dismissed: 0 });
      render(<CharactersPage />);

      await screen.findByText('先做这两件事，这个世界就活了');
      expect(document.querySelectorAll('.we-onboarding-step[data-state="checked"]')).toHaveLength(0);
    });

    it('有启用中的「一直生效」条目时世界前提打勾并排到最后，非一直生效或已禁用的不算', async () => {
      mocks.listWorldEntries.mockResolvedValue([
        { id: 'entry-1', title: '关键词条目', trigger_type: 'keyword', token: 0, sort_order: 0 },
        { id: 'entry-2', title: '禁用的前提', trigger_type: 'always', enabled: 0, token: 0, sort_order: 1 },
      ]);
      const { unmount } = render(<CharactersPage />);
      await screen.findByText('先做这两件事，这个世界就活了');
      expect(document.querySelectorAll('.we-onboarding-step[data-state="checked"]')).toHaveLength(0);
      unmount();

      mocks.listWorldEntries.mockResolvedValue([
        { id: 'entry-3', title: '世界前提', trigger_type: 'always', enabled: 1, token: 0, sort_order: 0 },
      ]);
      render(<CharactersPage />);
      await screen.findByText('先做这两件事，这个世界就活了');
      await waitFor(() => {
        const steps = document.querySelectorAll('.we-onboarding-step');
        expect([...steps].map((el) => el.dataset.state)).toEqual(['unchecked', 'checked']);
        expect(steps[1]).toHaveTextContent('写下这个世界的前提');
      });
    });

    it('点击「写下这个世界的前提」跳转到规则页并直接新建一条一直生效的条目', async () => {
      render(<CharactersPage />);
      fireEvent.click(await screen.findByText('写下这个世界的前提'));
      expect(mocks.navigate).toHaveBeenCalledWith('/worlds/world-1/rules?new=always');
    });

    it('点击「加一个角色」跳转到角色创建页', async () => {
      render(<CharactersPage />);
      fireEvent.click(await screen.findByText('加一个角色'));
      expect(mocks.navigate).toHaveBeenCalledWith(
        '/worlds/world-1/characters/new',
        { state: { backgroundLocation: { pathname: '/worlds/world-1', state: null } } },
      );
    });

    it('两步都完成后引导不再出现，恢复正常世界层布局', async () => {
      mocks.getCharactersByWorld.mockResolvedValue([{ id: 'char-1', name: '阿塔', description: '守夜人' }]);
      mocks.listWorldEntries.mockResolvedValue([{ id: 'entry-1', title: '规则', trigger_type: 'always', token: 0, sort_order: 0 }]);

      render(<CharactersPage />);

      await screen.findByText('世界规则');
      expect(screen.queryByText('先做这两件事，这个世界就活了')).not.toBeInTheDocument();
    });

    it('点击「跳过引导」持久化关闭状态，并立即隐藏引导', async () => {
      render(<CharactersPage />);
      fireEvent.click(await screen.findByText('跳过引导'));

      await waitFor(() => expect(mocks.updateWorld).toHaveBeenCalledWith('world-1', { onboarding_dismissed: 1 }));
      expect(screen.queryByText('先做这两件事，这个世界就活了')).not.toBeInTheDocument();
      // 关闭后恢复正常布局，能看到世界规则入口
      expect(await screen.findByText('世界规则')).toBeInTheDocument();
    });

    it('已被关闭过的世界即使未完成也不再展示引导', async () => {
      mocks.getWorld.mockResolvedValue({ id: 'world-1', description: '', onboarding_dismissed: 1 });
      render(<CharactersPage />);

      await screen.findByText('世界规则');
      expect(screen.queryByText('先做这两件事，这个世界就活了')).not.toBeInTheDocument();
    });
  });
});
