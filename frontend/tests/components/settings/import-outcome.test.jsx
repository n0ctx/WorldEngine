import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ImportExportPanel from '../../../src/components/settings/ImportExportPanel.jsx';

afterEach(() => vi.unstubAllGlobals());

const chat = { format: 'worldengine-global-settings-v1' };
const migration = { format: 'worldengine-migration-v1', global_settings: { chat }, worlds: [{}] };
const saved = { ok: true, mode: 'chat' };

describe.each([
  ['weglobal', 'global-settings', chat, /对话全局设置/],
  ['wemigration', 'migration', migration, /全局设置.*世界列表/],
])('%s 导入结果', (extension, resource, data, check) => {
  async function submit(response, { invalid = false } = {}) {
    vi.stubGlobal('fetch', vi.fn(response));
    const refresh = vi.fn();
    const { container } = render(<ImportExportPanel settingsMode="chat" onImportSuccess={refresh} />);
    const input = container.querySelector(`input[accept=".json,.${extension}.json"]`);
    const file = new File([invalid ? '{' : JSON.stringify(data)], `backup.${extension}.json`);
    fireEvent.change(input, { target: { files: [file] } });
    if (extension === 'wemigration' || !invalid) fireEvent.click(await screen.findByText('确认导入'));
    return refresh;
  }

  it.each([
    ['连接中断', async () => { throw new TypeError('Failed to fetch'); }],
    ['响应截断', async () => new Response('{')],
    ['响应为空', async () => new Response(null, { status: 204 })],
    ['响应缺少导入结果', async () => Response.json({})],
    ['响应与提交内容不符', async () => Response.json(extension === 'weglobal'
      ? { ok: true, mode: 'writing' } : { global_settings: { chat: saved }, worlds: [] })],
    ['设置未确认写入', async () => Response.json(extension === 'weglobal'
      ? { ok: false, mode: 'chat' } : { global_settings: {}, worlds: [{ id: 'one' }] })],
  ])('%s 时先核对，不自动重试或刷新', async (_, response) => {
    const refresh = await submit(response);
    const message = await screen.findByText(/无法确认.*重新连接.*检查.*确认未导入后再试/);
    expect(message).toHaveTextContent(check);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/${resource}/import`, expect.objectContaining({ method: 'POST' }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('服务器确认写入后才刷新页面数据', async () => {
    const refresh = await submit(async (_, options) => {
      if (options.method !== 'POST') return Response.json([]);
      return Response.json(extension === 'weglobal'
        ? saved : { global_settings: { chat: saved }, worlds: [{ id: 'one' }] });
    });
    expect(await screen.findByText(/导入成功/)).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('保留服务器明确拒绝的原因', async () => {
    const refresh = await submit(async () => Response.json({ error: '格式不正确' }, { status: 400 }));
    expect(await screen.findByText('导入失败：格式不正确')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('本地解析失败时不提交', async () => {
    await submit(vi.fn(), { invalid: true });
    expect(await screen.findByText(/导入失败：文件格式错误/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
