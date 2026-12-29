import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { importGlobalSettings, importMigration } from '../../../src/core/api/import-export';
import { request } from '../../../src/core/api/request';
import ImportExportPanel from '../../../src/components/settings/ImportExportPanel.jsx';

vi.mock('../../../src/core/api/import-export', async (importOriginal) => ({
  ...await importOriginal(),
  importGlobalSettings: vi.fn(async ({ mode = 'chat' }) => ({ mode })),
  importMigration: vi.fn(async () => ({ worlds: [{ id: 1 }] })),
}));
vi.mock('../../../src/core/api/request', () => ({ request: vi.fn(async () => []) }));

const legacy = { format: 'worldengine-global-settings-v1', custom_css_snippets: [] };
const writing = { ...legacy, mode: 'writing' };

function choose(container, data, extension = 'weglobal') {
  const input = container.querySelector(`input[accept=".json,.${extension}.json"]`);
  const file = new File([JSON.stringify(data)], `backup.${extension}.json`, { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
}

describe('ImportExportPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    request.mockResolvedValue([]);
  });

  it('选好旧版设置文件后先确认，取消则不导入，确认才导入对话设置', async () => {
    const { container } = render(<ImportExportPanel settingsMode="chat" />);
    choose(container, legacy);
    expect(await screen.findByText('覆盖对话全局设置？')).toBeInTheDocument();
    fireEvent.click(screen.getByText('取消'));
    expect(importGlobalSettings).not.toHaveBeenCalled();

    choose(container, legacy);
    fireEvent.click(await screen.findByText('确认导入'));
    expect(await screen.findByText('导入成功，已覆盖对话全局设置')).toBeInTheDocument();
    expect(importGlobalSettings).toHaveBeenCalledExactlyOnceWith(legacy);
  });

  it.each([
    ['chat', writing, '写作'],
    ['writing', { ...legacy, mode: 'chat' }, '对话'],
    ['writing', legacy, '对话'],
  ])('在 %s 模式选择 %j 时提示切换到%s，不确认也不提交', async (mode, data, target) => {
    const { container } = render(<ImportExportPanel settingsMode={mode} />);
    choose(container, data);
    expect(await screen.findByText(new RegExp(`切换到${target}`))).toBeInTheDocument();
    expect(screen.queryByText('确认导入')).not.toBeInTheDocument();
    expect(importGlobalSettings).not.toHaveBeenCalled();
  });

  it('读文件期间切换模式，读完后也不会弹出确认框', async () => {
    const { container, rerender } = render(<ImportExportPanel settingsMode="writing" />);
    choose(container, writing);
    rerender(<ImportExportPanel settingsMode="chat" />);
    expect(await screen.findByText('导入设置文件')).toBeEnabled();
    expect(screen.queryByText('确认导入')).not.toBeInTheDocument();
    expect(importGlobalSettings).not.toHaveBeenCalled();
  });

  it('切换模式使待确认的设置导入失效', async () => {
    const { container, rerender } = render(<ImportExportPanel settingsMode="writing" />);
    choose(container, writing);
    await screen.findByText('覆盖写作全局设置？');
    rerender(<ImportExportPanel settingsMode="chat" />);
    await waitFor(() => expect(screen.queryByText('确认导入')).not.toBeInTheDocument());
    expect(importGlobalSettings).not.toHaveBeenCalled();
  });

  it('确认后原样提交写作设置并刷新', async () => {
    const refresh = vi.fn();
    const { container } = render(<ImportExportPanel settingsMode="writing" onImportSuccess={refresh} />);
    choose(container, writing);
    fireEvent.click(await screen.findByText('确认导入'));
    expect(await screen.findByText('导入成功，已覆盖写作全局设置')).toBeInTheDocument();
    expect(importGlobalSettings).toHaveBeenCalledExactlyOnceWith(writing);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('设置已写入但刷新配置失败时，提示刷新而不是再次导入', async () => {
    const refresh = vi.fn().mockRejectedValue(new Error('offline'));
    const { container } = render(<ImportExportPanel settingsMode="writing" onImportSuccess={refresh} />);
    choose(container, writing);
    fireEvent.click(await screen.findByText('确认导入'));
    expect(await screen.findByText(/导入成功.*写作.*刷新页面/)).toBeInTheDocument();
    expect(importGlobalSettings).toHaveBeenCalledTimes(1);
  });

  it.each(['custom-css-snippets', 'regex-rules'])('迁移后刷新 %s 失败仍显示已创建的世界数，避免重复导入', async (resource) => {
    request.mockImplementation(async (url) => {
      if (url.includes(resource)) throw new Error('offline');
      return [];
    });
    const { container } = render(<ImportExportPanel settingsMode="chat" />);
    choose(container, { format: 'worldengine-migration-v1' }, 'wemigration');
    fireEvent.click(await screen.findByText('确认导入'));
    expect(await screen.findByText(/迁移导入成功.*创建 1 个世界.*刷新页面.*无需重复导入/)).toBeInTheDocument();
    expect(importMigration).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ chat: {} }, '对话全局设置'], [{ writing: {} }, '写作全局设置'],
    [{ chat: {}, writing: {} }, '对话与写作全局设置'], [{}, '未覆盖全局设置'],
  ])('按实际结果报告迁移范围 %j', async (global_settings, label) => {
    importMigration.mockResolvedValueOnce({ global_settings, worlds: [] });
    const { container } = render(<ImportExportPanel settingsMode="chat" />);
    choose(container, { format: 'worldengine-migration-v1' }, 'wemigration');
    fireEvent.click(await screen.findByText('确认导入'));
    expect((await screen.findByText(/迁移导入成功/)).textContent).toContain(label);
  });

  it('服务器拒绝导入时显示原始错误，不刷新页面数据', async () => {
    importGlobalSettings.mockRejectedValueOnce(new Error('设置无效'));
    const refresh = vi.fn();
    const { container } = render(<ImportExportPanel settingsMode="writing" onImportSuccess={refresh} />);
    choose(container, writing);
    fireEvent.click(await screen.findByText('确认导入'));
    expect(await screen.findByText('导入失败：设置无效')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('说明迁移包不含故事线历史和密钥', () => {
    render(<ImportExportPanel settingsMode="chat" />);
    expect(screen.getByText(/不含对话或写作的故事线历史.*API Key/)).toBeInTheDocument();
  });
});
