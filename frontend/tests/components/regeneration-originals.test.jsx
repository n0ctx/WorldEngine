import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import RegenerationOriginals from '../../src/components/chat/RegenerationOriginals.jsx';

it('只复制原始 AI 正文，不混入选项；剪贴板不可用时仍能手动复制', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    render(<RegenerationOriginals originals={[
      { content: ' 第一段\n', options: ['选项'] }, { content: '第二段', options: [] },
    ]} />);
    fireEvent.click(screen.getByText('查看重新生成前的 AI 原文'));
    expect(screen.getByText('原选项：选项')).toBeInTheDocument();
    const button = screen.getByText('复制全部正文');
    fireEvent.click(button);
    await screen.findByText('已复制正文');
    expect(writeText).toHaveBeenCalledWith(' 第一段\n\n\n第二段');
    fireEvent.click(button);
    await screen.findByText('无法自动复制，请选中原文手动复制');
    expect(screen.getByText('第二段')).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});
