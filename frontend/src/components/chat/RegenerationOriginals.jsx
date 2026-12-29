import { useState } from 'react';
import Button from '../ui/Button.jsx';

export default function RegenerationOriginals({ originals }) {
  const [feedback, setFeedback] = useState('');
  if (!originals?.length) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(originals.map(({ content }) => content).join('\n\n'));
      setFeedback('已复制正文');
    } catch {
      setFeedback('无法自动复制，请选中原文手动复制');
    }
  }

  return (
    <details className="we-type-caption max-h-[30vh] overflow-auto">
      <summary className="cursor-pointer">查看重新生成前的 AI 原文</summary>
      <p>仅备份 AI 文字，不会恢复会话状态。保存新消息后备份会清除。</p>
      <Button type="button" variant="secondary" size="sm" onClick={copy}>复制全部正文</Button>
      <span role="status">{feedback}</span>
      {originals.map(({ content, options }, index) => (
        <div key={index} className="my-2 whitespace-pre-wrap break-words select-text">
          <p>{content}</p>
          {options.length > 0 && <p>原选项：{options.join(' / ')}</p>}
        </div>
      ))}
    </details>
  );
}
