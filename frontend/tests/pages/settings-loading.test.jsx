import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettingsPage from '../../src/pages/SettingsPage/index.jsx';

vi.mock('../../src/components/settings/LlmConfigPanel', () => ({ default: () => <div>模型设置表单</div> }));

function openSettings() {
  localStorage.removeItem('we:settings:mode');
  render(<MemoryRouter><SettingsPage /></MemoryRouter>);
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('we:settings:mode');
});

it.each([['正则规则', 'regex-rules', '启用规则'], ['自定义 CSS', 'custom-css-snippets', '启用片段']])(
  '切换模式再切回，较晚保存的%s仍会更新目前的开关', async (label, path, toggle) => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const row = { id: '1', scope: 'user_input', name: '待保存', pattern: 'abc', enabled: 1 };
    vi.stubGlobal('fetch', async (url, options) => {
      if (url === '/api/config') return Response.json({});
      if (options.method === 'PUT') {
        await pending;
        Object.assign(row, JSON.parse(options.body));
        return Response.json(row);
      }
      return Response.json(url.endsWith(path + '?mode=chat') ? [row] : []);
    });
    openSettings();
    fireEvent.click(await screen.findByText(label));
    fireEvent.click(await screen.findByRole('switch', { name: toggle }));
    fireEvent.click(screen.getByRole('radio', { name: '写作' }));
    expect(screen.queryByText('待保存')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '对话' }));
    expect(await screen.findByRole('switch', { name: toggle })).toBeChecked();
    await act(async () => { release(); });
    expect(row.enabled).toBe(0);
    expect(screen.getByRole('switch', { name: toggle })).not.toBeChecked();
  },
);

it('读取设置失败可重试，加载成功前不展示可编辑的默认配置', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: '服务暂不可用' }, { status: 503 }))
    .mockImplementation(async () => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  openSettings();
  const retry = await screen.findByRole('button', { name: '重试' });
  expect(screen.queryByText('模型设置表单')).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(await screen.findByText('模型设置表单')).toBeInTheDocument();
});

it.each([['正则规则', 'regex-rules', 'regex'], ['自定义 CSS', 'custom-css-snippets', 'css']])(
  '助手更新%s后初始请求不能覆盖新列表', async (label, path, resource) => {
    let release;
    const initial = new Promise((resolve) => { release = resolve; });
    const row = { id: '1', scope: 'user_input', pattern: 'abc', enabled: 1 };
    let requests = 0;
    vi.stubGlobal('fetch', async (url) => {
      if (url === '/api/config') return Response.json({});
      if (url !== '/api/' + path + '?mode=chat') return Response.json([]);
      return Response.json(++requests === 1 ? await initial : [{ ...row, name: '新版本' }]);
    });
    openSettings();
    fireEvent.click(await screen.findByText(label));
    await waitFor(() => expect(requests).toBe(1));
    act(() => { window.dispatchEvent(new Event('we:' + resource + '-updated')); });
    expect(await screen.findByText('新版本')).toBeInTheDocument();
    await act(async () => { release([{ ...row, name: '旧版本' }]); });
    expect(screen.queryByText('旧版本')).not.toBeInTheDocument();
    expect(screen.getByText('新版本')).toBeInTheDocument();
  },
);

it.each([['正则规则', 'regex-rules'], ['自定义 CSS', 'custom-css-snippets']])(
  '切换模式后迟到的对话%s不能替换写作列表', async (label, path) => {
    let release;
    const chat = new Promise((resolve) => { release = resolve; });
    const row = { id: '1', scope: 'user_input', pattern: 'abc', enabled: 1 };
    const fetch = vi.fn(async (url) => {
      if (url === '/api/config') return Response.json({});
      if (url === '/api/' + path + '?mode=chat') return Response.json(await chat);
      if (url === '/api/' + path + '?mode=writing') return Response.json([{ ...row, name: '写作专用' }]);
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetch);
    openSettings();
    fireEvent.click(await screen.findByText(label));
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith(path + '?mode=chat'))).toBe(true));
    fireEvent.click(screen.getByRole('radio', { name: '写作' }));
    expect(await screen.findByText('写作专用')).toBeInTheDocument();
    await act(async () => { release([{ ...row, name: '对话专用' }]); });
    expect(screen.queryByText('对话专用')).not.toBeInTheDocument();
    expect(screen.getByText('写作专用')).toBeInTheDocument();
  },
);
