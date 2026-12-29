import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import ReadingTab from '../sketch/ReadingTab.jsx';
import { samples } from '../sketch/worldSamples.js';

const click = name => fireEvent.click(screen.getByRole('button', { name }));
const switchTo = id => fireEvent.change(screen.getByLabelText('切换世界'), { target: { value: id } });
const active = () => document.querySelector('.we-sketch-compare__body > div:not([hidden]) > .we-sketch-edition');
const input = () => screen.getByRole('textbox', { name: '下一步行动' });
function mount() {
  render(<MemoryRouter><ReadingTab startImmersive startWorld="everyday" /></MemoryRouter>);
}

afterEach(cleanup);

it('keeps scene, character edits, and action drafts separate when switching in place', () => {
  mount();
  expect(active().querySelector('img')).toBeNull();
  expect(screen.getByRole('heading', { name: '星期三的洗衣店' })).toBeVisible();
  click('推门进去');
  for (const world of samples) {
    switchTo(world.id);
    expect(input()).toHaveValue('');
    fireEvent.change(input(), { target: { value: world.name } });
    click('人物资料');
    const field = screen.getByRole('textbox', { name: '人物背景' });
    expect(field).toHaveValue(world.cast[0].story);
    fireEvent.change(field, { target: { value: world.place } });
    click(/返回对话/);
  }
  for (const world of samples) {
    switchTo(world.id);
    expect(input()).toHaveValue(world.name);
    click('人物资料');
    expect(screen.getByRole('textbox', { name: '人物背景' })).toHaveValue(world.place);
    click(/返回对话/);
  }
});

it('applies reading controls across worlds and degrades gracefully on missing files', () => {
  mount();
  switchTo('harbor');
  fireEvent.error(screen.getByAltText('雾港来信'));
  expect(screen.getByRole('heading', { name: '雾港来信' })).toBeVisible();
  click('走进档案室');
  const background = () => active().querySelector('.we-sketch-painting img');
  expect(background().src).toContain('archive');
  fireEvent.error(background());
  expect(background().src).toContain('quay');
  fireEvent.error(background());
  expect(active()).toHaveAttribute('data-media', 'none');
  click('阅读工具');
  fireEvent.click(screen.getByLabelText('显示世界素材'));
  fireEvent.click(screen.getByLabelText(/对话时隐藏/));
  fireEvent.change(screen.getByRole('slider'), { target: { value: '24' } });
  switchTo('mountain');
  expect(active().style.getPropertyValue('--size')).toBe('24px');
  expect(active()).toHaveAttribute('data-focus', 'true');
  expect(background()).toBeNull();
  click('阅读工具');
  fireEvent.click(screen.getByLabelText('显示世界素材'));
  fireEvent.click(screen.getByLabelText(/对话时隐藏/));
  click('收起');
  expect(active()).toHaveAttribute('data-media', 'portrait');
});

it.each(samples)('runs both branches and rewinds without leaking content: $name', world => {
  mount();
  switchTo(world.id);
  const view = within(active());
  expect(active()).toHaveAttribute('data-media', world.cover ? 'cover' : world.portrait ? 'portrait' : 'none');
  click(world.enter);
  for (const [label, text, outcome] of world.choices) {
    fireEvent.click(view.getByText(world.clue));
    click(label);
    expect(input()).toHaveValue(text);
    click('写入');
    expect(active().querySelector('.we-sketch-outcome p').textContent).toBe(outcome);
    expect(view.getByRole('button', { name: text })).toBeDisabled();
    expect(view.getByRole('button', { name: world.turns[1] })).toBeEnabled();
    click(world.rewind || '回到选择之前');
    expect(view.queryByText(text)).toBeNull();
  }
});
