/** 本轮掷骰结果的渲染：只写命中了区间且配了提示词的骰子。正文模型与状态副模型共用。 */

import { loadBackendPrompt } from './prompt-loader.js';

export function renderDiceSection(record, tv) {
  const hits = (record?.results ?? []).filter((result) => !result.skipped && result.prompt.trim());
  if (hits.length === 0) return '';
  const blocks = hits.map(({ name, faces, value, prompt }) => {
    const text = tv(prompt).replaceAll('{{点数}}', String(value)).replaceAll('{{面数}}', String(faces));
    return `【${name}】${faces} 面，掷出 ${value}\n${text}`;
  });
  return `<dice_result>\n${[loadBackendPrompt('dice-result.md'), ...blocks].join('\n\n')}\n</dice_result>`;
}

/** 续写没有本轮新输入，结果附在被续写那轮的 user 消息末尾；这样以 assistant 收尾的预填续写也能带上。 */
export function appendToLastUser(messages, text) {
  const index = messages.findLastIndex((message) => message.role === 'user');
  if (!text || index < 0) return;
  const { content } = messages[index];
  messages[index] = {
    ...messages[index],
    content: Array.isArray(content) ? [...content, { type: 'text', text }] : `${content}\n\n${text}`,
  };
}
