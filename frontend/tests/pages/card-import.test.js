import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCardImport } from '../../src/pages/CharactersPage/hooks/useCardImport.js';
import { useWorldsPageController } from '../../src/pages/WorldsPage/useWorldsPageController.js';
import { log } from '../../src/core/utils/logger.js';

vi.mock('../../src/core/utils/logger.js', () => ({ log: { error: vi.fn(), warn: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const cards = [
  ['世界列表', 'handleImportWorldFile', '/api/worlds/import'],
  ['角色列表', 'handleImportCharFile', '/api/worlds/w/import-character'],
  ['我扮演', 'handleImportPersonaFile', '/api/worlds/w/import-persona'],
];

describe.each(cards)('%s', (scope, handler, endpoint) => {
  async function submit(response) {
    const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json([])));
    vi.stubGlobal('fetch', request);
    const { result } = renderHook(handler === 'handleImportWorldFile'
      ? useWorldsPageController
      : () => useCardImport('w', vi.fn(), vi.fn()));
    await waitFor(() => expect(result.current.loading).toBeFalsy());
    request.mockClear();
    request.mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('离线'));
    const target = { files: [new File(['{}'], 'card.json')], value: 'card.json' };
    await act(() => result.current[handler]({ target }));
    expect(target.value).toBe('');
    expect(request.mock.calls.filter(([, options]) => options?.method === 'POST').map(([url]) => url)).toEqual([endpoint]);
    return [result.current.loadError, ...[...log.warn.mock.calls, ...log.error.mock.calls].map(([, , opts]) => opts.toast)].join('');
  }

  it('网关丢失响应时提示检查对应列表后再试', async () => {
    const message = await submit(new Response(null, { status: 502 }));
    expect(message).toContain('无法确认导入结果');
    expect(message).toContain(scope);
    expect(message).toContain('确认未导入后再试');
    expect(message).not.toContain('导入失败');
  });

  it('保留服务端明确的拒绝原因', async () => {
    expect(await submit(Response.json({ error: '文件不兼容' }, { status: 400 }))).toBe('导入失败：文件不兼容');
  });

  it('创建成功后列表刷新失败时不提示重复导入', async () => {
    const message = await submit(Response.json({ id: 'new', world_id: 'w' }, { status: 201 }));
    expect(message).toContain('已导入');
    expect(message).toContain('无需重复导入');
    expect(message).not.toContain('导入失败');
  });
});
