import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  downloadCharacterCard,
  downloadGlobalSettings,
  downloadPersonaCard,
  downloadWorldCard,
  exportCharacter,
  exportPersona,
  exportWorld,
  exportGlobalSettings,
  ImportOutcomeUnknown,
  importCharacter,
  importPersona,
  importGlobalSettings,
  importWorld,
  readJsonFile,
} from '../../src/core/api/import-export.js';

describe('import export api', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });

  it('会发送导入导出请求并带上关键 query 参数', async () => {
    await exportCharacter('char-1');
    await exportPersona('persona-1');
    await exportWorld('world-1');
    await exportGlobalSettings('writing');
    fetch.mockResolvedValueOnce(Response.json({ ok: true, mode: 'chat' }));
    await importGlobalSettings({ a: 1 });
    fetch.mockResolvedValueOnce(Response.json({ id: 'new-world' }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ id: 'new-character', world_id: 'world-1' }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ id: 'new-persona', world_id: 'world-1' }, { status: 201 }));
    await expect(importWorld({ world: { name: '群星海' } })).resolves.toEqual({ id: 'new-world' });
    await importCharacter('world-1', { character: { name: '阿塔' } });
    await importPersona('world-1', { persona: { name: '旅者' } });

    expect(fetch).toHaveBeenNthCalledWith(1, '/api/characters/char-1/export', expect.any(Object));
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/personas/persona-1/export', expect.any(Object));
    expect(fetch).toHaveBeenNthCalledWith(3, '/api/worlds/world-1/export', expect.any(Object));
    expect(fetch).toHaveBeenNthCalledWith(4, '/api/global-settings/export?mode=writing', expect.any(Object));
    expect(fetch).toHaveBeenNthCalledWith(5, '/api/global-settings/import', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ a: 1 }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(6, '/api/worlds/import', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ world: { name: '群星海' } }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(7, '/api/worlds/world-1/import-character', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ character: { name: '阿塔' } }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(8, '/api/worlds/world-1/import-persona', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ persona: { name: '旅者' } }),
    }));
  });

  it.each([
    ['世界卡', () => importWorld({})],
    ['角色卡', () => importCharacter('w', {})],
    ['玩家卡', () => importPersona('w', {})],
  ])('%s 缺少新建记录 ID 或断线时无法确认导入，明确的服务端错误照常返回', async (_, submit) => {
    fetch.mockResolvedValueOnce(Response.json({ ok: true }, { status: 201 }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json({ error: '部分文件未恢复' }, { status: 500 }));
    await expect(submit()).rejects.toBeInstanceOf(ImportOutcomeUnknown);
    await expect(submit()).rejects.toBeInstanceOf(ImportOutcomeUnknown);
    await expect(submit()).rejects.toThrow('部分文件未恢复');
  });

  it('下载类接口会创建链接并回收 object URL', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    const click = vi.fn();
    const anchor = { click };
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    vi.spyOn(document, 'createElement').mockReturnValue(anchor);

    await downloadCharacterCard('char-1', 'char.json');
    await downloadWorldCard('world-1', 'world.json');
    await downloadPersonaCard('persona-1', 'persona.json');
    await downloadGlobalSettings('chat');

    expect(createObjectURL).toHaveBeenCalledTimes(4);
    expect(click).toHaveBeenCalledTimes(4);
    expect(revokeObjectURL).toHaveBeenCalledTimes(4);
  });

  it('readJsonFile 在解析失败时会返回明确错误', async () => {
    const originalReader = global.FileReader;
    class MockReader {
      readAsText() {
        this.onload({ target: { result: '{bad json' } });
      }
    }
    vi.stubGlobal('FileReader', MockReader);

    await expect(readJsonFile(new File(['x'], 'bad.json'))).rejects.toThrow('文件格式错误，无法解析 JSON');

    if (originalReader) {
      vi.stubGlobal('FileReader', originalReader);
    }
  });
});
