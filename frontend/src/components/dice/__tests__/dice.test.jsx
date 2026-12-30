import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../../core/api/dice.js';
import { listPersonaStateFields } from '../../../core/api/persona-state-fields.js';
import { getPersonaStateValues } from '../../../core/api/persona-state-values.js';
import { takeArmedDice, useDiceStore } from '../../../core/state/dice.js';
import DiceRecord, { RollButton } from '../DiceRecord.jsx';
import DiceSection from '../DiceSection.jsx';
import DiceStage from '../DiceStage.jsx';
import DiceTray from '../DiceTray.jsx';

vi.mock('../../../core/api/dice.js');
vi.mock('../../../core/api/persona-state-fields.js');
vi.mock('../../../core/api/persona-state-values.js');

const die = (patch) => ({ id: 'm1', name: '撬锁', enabled: 1, trigger_mode: 'manual', face_source: 'fixed', faces: 20, field_id: null, bands: [], ...patch });
const result = (patch) => ({ diceId: 'm1', name: '撬锁', trigger: 'manual', faces: 20, value: 3, band: { min: 1, max: 5 }, prompt: '失败', binding: null, skipped: null, ...patch });

beforeEach(() => {
  useDiceStore.setState({ diceByWorld: {}, armed: [], roll: null });
  listPersonaStateFields.mockResolvedValue([]);
  getPersonaStateValues.mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('骰子盘', () => {
  it('没有启用的骰子时引导去添加；手动骰子可点亮，自动骰子只列出', async () => {
    api.listDice.mockResolvedValue([die({ enabled: 0 })]);
    const { unmount } = render(<MemoryRouter><DiceTray worldId="w" /></MemoryRouter>);
    await waitFor(() => expect(useDiceStore.getState().diceByWorld.w).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '骰子' }));
    expect(screen.getByRole('button', { name: '去添加骰子' })).toBeInTheDocument();
    unmount();

    api.listDice.mockResolvedValue([die(), die({ id: 'a1', name: '命运', trigger_mode: 'auto' })]);
    render(<MemoryRouter><DiceTray worldId="w" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '骰子' }));
    expect(screen.getByText('每轮自动掷：命运')).toBeInTheDocument();
    const item = screen.getByRole('button', { name: /撬锁/ });
    fireEvent.click(item);
    expect(item).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '骰子，已点亮 1 颗' })).toBeInTheDocument();
  });

  it('写卡助手改了世界内容后重新读取骰子', async () => {
    api.listDice.mockResolvedValue([]);
    render(<MemoryRouter><DiceTray worldId="w" /></MemoryRouter>);
    await waitFor(() => expect(api.listDice).toHaveBeenCalledTimes(1));
    api.listDice.mockResolvedValue([die()]);
    act(() => { window.dispatchEvent(new Event('we:world-updated')); });
    await waitFor(() => expect(useDiceStore.getState().diceByWorld.w).toHaveLength(1));
  });

  it('换到别的世界时清空点亮的骰子', () => {
    api.listDice.mockResolvedValue([]);
    const { rerender } = render(<MemoryRouter><DiceTray worldId="w1" /></MemoryRouter>);
    act(() => useDiceStore.setState({ armed: ['m1'] }));
    rerender(<MemoryRouter><DiceTray worldId="w1" /></MemoryRouter>);
    expect(useDiceStore.getState().armed).toEqual(['m1']);
    rerender(<MemoryRouter><DiceTray worldId="w2" /></MemoryRouter>);
    expect(useDiceStore.getState().armed).toEqual([]);
  });

  it('发送时取走点亮的骰子；玩家消息没保存成功才还回去', () => {
    useDiceStore.setState({ armed: ['m1'] });
    const failed = takeArmedDice();
    expect(failed.diceIds).toEqual(['m1']);
    expect(useDiceStore.getState().armed).toEqual([]);
    failed.guard({}).onError('网络错误');
    expect(useDiceStore.getState().armed).toEqual(['m1']);

    const saved = takeArmedDice().guard({});
    saved.onUserSaved('u1');
    saved.onError('模型报错');
    expect(useDiceStore.getState().armed).toEqual([]);
  });
});

describe('掷骰台', () => {
  it('只播实际掷出的骰子，向读屏报结果，停留后自己收起', () => {
    vi.useFakeTimers();
    render(<DiceStage />);
    act(() => useDiceStore.getState().playRoll({ results: [result({ skipped: '停用' })] }));
    expect(screen.queryByRole('button')).toBeNull();
    act(() => useDiceStore.getState().playRoll({ results: [result(), result({ skipped: '停用' })] }));
    expect(screen.getByRole('status')).toHaveTextContent('撬锁，20 面，掷出 3，命中 1–5');
    expect(screen.getByRole('button', { name: '收起掷骰结果' })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(5000));
    expect(useDiceStore.getState().roll).toBeNull();
  });
});

describe('掷骰记录', () => {
  it('显示点数与跳过原因，可重掷；待重掷的旧记录不显示', () => {
    const onReroll = vi.fn();
    const message = { id: 'u1', dice_rolls: { status: 'rolled', results: [result(), result({ name: '命运', value: null, faces: null, band: null, skipped: '骰子已停用' })] } };
    const { rerender } = render(<DiceRecord message={message} onReroll={onReroll} />);
    fireEvent.click(screen.getByRole('button', { name: /掷出 3/ }));
    expect(screen.getByText('这轮没掷：骰子已停用')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重掷并重写' }));
    expect(onReroll).toHaveBeenCalledWith('u1');
    rerender(<DiceRecord message={{ id: 'u1', dice_rolls: { status: 'stale', results: message.dice_rolls.results } }} />);
    expect(screen.queryByRole('group', { name: '本轮掷骰' })).toBeNull();
  });

  it('只有世界有自动骰子、且这条还没掷过时才给「掷骰」', () => {
    const props = { worldId: 'w', onReroll: vi.fn() };
    const { rerender } = render(<RollButton message={{ id: 'u1' }} {...props} />);
    expect(screen.queryByRole('button')).toBeNull();
    act(() => useDiceStore.setState({ diceByWorld: { w: [die({ trigger_mode: 'auto' })] } }));
    expect(screen.getByRole('button')).toBeInTheDocument();
    rerender(<RollButton message={{ id: 'u1', dice_rolls: { status: 'rolled', results: [result()] } }} {...props} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('骰子配置', () => {
  it('没有数值状态时能力判定退为固定面数；重叠时不能保存，改好后按数字提交', async () => {
    api.listDice.mockResolvedValue([]);
    api.createDie.mockResolvedValue({});
    render(<DiceSection worldId="w" />);
    await screen.findByText('还没有骰子');
    fireEvent.click(screen.getByRole('button', { name: '+ 能力判定' }));
    expect(screen.getByText(/先用固定的 20 面/)).toBeInTheDocument();
    const starts = screen.getAllByLabelText('从几点');
    fireEvent.change(starts[1], { target: { value: '5' } });
    expect(screen.getByText('与 1–5 重叠')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.change(starts[1], { target: { value: '7' } });
    expect(screen.getByText('掷到 6 时，不影响故事。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.createDie).toHaveBeenCalled());
    expect(api.createDie.mock.calls[0][1]).toMatchObject({ face_source: 'fixed', faces: 20, field_id: null, trigger_mode: 'manual' });
    expect(api.createDie.mock.calls[0][1].bands.map((band) => [band.min, band.max])).toEqual([[1, 5], [7, 14], [15, null]]);
  });

  it('按当前玩家的初始值算面数，不用字段默认值；试掷不会提交表单', async () => {
    listPersonaStateFields.mockResolvedValue([{ id: 'f', field_key: 'str', label: '力量', type: 'number', default_value: '10' }]);
    getPersonaStateValues.mockResolvedValue([{ field_key: 'str', default_value_json: '14' }]);
    api.listDice.mockResolvedValue([]);
    render(<DiceSection worldId="w" />);
    await screen.findByText('还没有骰子');
    fireEvent.click(screen.getByRole('button', { name: '+ 能力判定' }));
    expect(screen.getByText(/初始值是 14 面/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '试掷' })).toHaveAttribute('type', 'button');
  });

  it('绑定的状态被删除时明确提示', async () => {
    api.listDice.mockResolvedValue([die({ face_source: 'persona_state' })]);
    render(<DiceSection worldId="w" />);
    expect(await screen.findByText('绑定的状态已删除')).toBeInTheDocument();
  });
});
