import { Blob as NodeBlob } from 'node:buffer';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ImportExportPanel from '../../../src/components/settings/ImportExportPanel.jsx';
import { importMigration, readJsonFile } from '../../../src/core/api/import-export.js';

const migration = { format: 'worldengine-migration-v1', worlds: [] };
const warning = /当前版本无法导入.*退出应用.*复制整个应用数据目录/;
const createObjectURL = vi.fn(() => 'blob:mock');

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('不应提交')));
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  createObjectURL.mockClear();
});

async function download(data) {
  fetch.mockResolvedValue({ ok: true, json: async () => data });
  render(<ImportExportPanel settingsMode="chat" />);
  await act(async () => { fireEvent.click(screen.getByText('导出迁移包')); });
  expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
}

it('可导入时仍提示成功', async () => {
  await download(migration);
  expect(screen.getByText('迁移包导出成功')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith('/api/migration/export?checkImport=1', expect.anything());
});

it('世界卡校验失败时提示完整备份方法，不把警告写进文件', async () => {
  await download({ ...migration, import_warning: '世界卡：导入卡过大' });
  expect(screen.getByText(warning)).toHaveTextContent('导入卡过大');
  expect(screen.queryByText('迁移包导出成功')).not.toBeInTheDocument();
  expect(await readJsonFile(createObjectURL.mock.calls[0][0])).toEqual(migration);
});

it('四张独立可导入的卡合计超过 20 MiB，仍下载并警告，旧文件也不会提交', async () => {
  // 大文件用原生 Blob，避免 jsdom 逐字符转换耗时。
  vi.stubGlobal('Blob', NodeBlob);
  const card = { world: { cover_base64: 'A'.repeat(4 * Math.ceil((4 * 1024 * 1024 + 82) / 3)) } };
  const data = { ...migration, worlds: Array(4).fill(card) };
  await download(data);
  expect(screen.getByText(warning)).toHaveTextContent('迁移包过大');
  fetch.mockClear();
  await expect(importMigration(data)).rejects.toThrow(warning);
  expect(fetch).not.toHaveBeenCalled();
});

it('卡和请求都刚好达到上限时仍按紧凑格式提交', async () => {
  const card = { padding: '' };
  card.padding = 'a'.repeat(8 * 1024 * 1024 - JSON.stringify(card).length);
  const data = { ...migration, worlds: [card, card], padding: '' };
  data.padding = 'b'.repeat(20 * 1024 * 1024 - JSON.stringify(data).length);
  fetch.mockResolvedValue({ ok: true, json: async () => ({ global_settings: {}, worlds: [{ id: 'one' }, { id: 'two' }] }) });
  await importMigration(data);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].body.length).toBe(20 * 1024 * 1024);
});

it('旧迁移包按紧凑 JSON 的 UTF-8 字节数检查单张世界卡', async () => {
  const card = { world: { name: '界'.repeat(3 * 1024 * 1024) } };
  await expect(importMigration({ ...migration, worlds: [card] })).rejects.toThrow(/世界卡过大/);
  expect(fetch).not.toHaveBeenCalled();
});
