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

  it.each(['minimax-coding', 'minimax-coding-intl'])('%s 不要求填接口地址，M4 的思考下拉不提供关闭', (provider) => {
    renderPanel({ llm: { provider, model: 'MiniMax-M4', thinking_level: 'effort_low' } });
    expect(screen.queryByText('接口地址')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '低' }));
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['自动（模型默认）', '开启', '低', '中', '高', '超高', '最高']);
  });

  it.each(['xiaomi-coding', 'xiaomi-coding-sgp', 'xiaomi-coding-ams'])('%s 不要求填接口地址', (provider) => {
    renderPanel({ llm: { provider, model: 'mimo-v2.6-pro' } });
    expect(screen.getByText(/请选和订阅地区一致的服务商/)).toBeInTheDocument();
    expect(screen.queryByText('接口地址')).not.toBeInTheDocument();
  });

  it('按量付费的小米不要求填接口地址', () => {
    const llm = { provider: 'xiaomi', model: 'mimo-v2.6-pro' };
    renderPanel({ llm, auxLlm: llm });
    expect(screen.queryByText('接口地址')).not.toBeInTheDocument();
  });

  it('不再渲染 Embedding 区块或其测试按钮', async () => {
    renderPanel();

    await waitFor(() => expect(screen.getByText('模型')).toBeInTheDocument());
    expect(screen.queryByText('Embedding 模型')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /测试 Embedding/ })).not.toBeInTheDocument();
    expect(screen.getByText(/仅对 LLM 网络请求生效/)).toBeInTheDocument();
  });
});
