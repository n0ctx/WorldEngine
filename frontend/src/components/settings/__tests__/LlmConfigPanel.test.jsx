import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LlmConfigPanel from '../LlmConfigPanel.jsx';
import { SETTINGS_MODE } from '../../../core/constants/settings.js';

vi.mock('../../../core/api/config', () => ({
  updateProviderKey: vi.fn(),
  fetchModels: vi.fn(async () => ({ models: [] })),
  testConnection: vi.fn(),
}));

function renderPanel(overrides = {}) {
  return render(
    <LlmConfigPanel
      settingsMode={SETTINGS_MODE.CHAT}
      llm={{}}
      onLlmChange={vi.fn()}
      auxLlm={{}}
      onAuxLlmChange={vi.fn()}
      onAuxApiKeySave={vi.fn()}
      fetchAuxModels={vi.fn(async () => ({ models: [] }))}
      testAuxConnection={vi.fn()}
      assistantModelSource="main"
      onAssistantModelSourceChange={vi.fn()}
      proxyUrl=""
      onProxyUrlSave={vi.fn()}
      {...overrides}
    />,
  );
}

describe('LlmConfigPanel', () => {
  it('Qwen4 RP 的思考下拉显示超高档，不显示中档', () => {
    const llm = { provider: 'llamacpp', model: 'qwen4-35b-rp', thinking_level: 'effort_low' };
    renderPanel({ llm, auxLlm: llm });
    const triggers = screen.getAllByRole('button', { name: '低' });
    expect(triggers).toHaveLength(2);
    fireEvent.click(triggers[0]);
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['自动（模型默认）', '关闭', '低', '高', '超高']);
  });

  it('MiniMax Coding Plan 可填接口地址，M4 的思考下拉不提供关闭', () => {
    renderPanel({ llm: { provider: 'minimax-coding', model: 'MiniMax-M4', thinking_level: 'effort_low' } });
    expect(screen.getByPlaceholderText('https://api.minimax.cn/anthropic')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '低' }));
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['自动（模型默认）', '开启', '低', '中', '高', '超高', '最高']);
  });

  it('不再渲染 Embedding 区块或其测试按钮', async () => {
    renderPanel();

    await waitFor(() => expect(screen.getByText('模型')).toBeInTheDocument());
    expect(screen.queryByText('Embedding 模型')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /测试 Embedding/ })).not.toBeInTheDocument();
    expect(screen.getByText(/仅对 LLM 网络请求生效/)).toBeInTheDocument();
  });
});
