const GENERIC_WORDS = new Set((
  '继续 续写 接着 然后 开始 现在 这里 那里 这个 那个 什么 怎么 为什么 自己 他们 她们 我们 你们 ' +
  '已经 还是 不要 不能 需要 可以 应该 一下 一个 看到 看着 说话 动作 对话 描写 人物 角色 关系 ' +
  '保持 节奏 情节 剧情 故事 发展 推进 细节 场景 心理 内心 视角 第一人称 第三人称 章节 下章 写下 一章 ' +
  '写下去 一段 重复 前文 上文 对白 回答 反应 聚焦 选择 哪儿 哪里 没有 只是 依然 如何 转身 走进 伏笔 人称 写作 风格 语气 语言 叙事 展开 自然 内容 表现'
).split(' '));

// 长篇粘贴只取首尾线索，限制分词及反复试排的成本。
const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const CUE_WINDOW = 512;

export function turnWords(userMessage, omitNegated = false) {
  const words = new Set();
  let cue = userMessage.length > 2 * CUE_WINDOW
    ? userMessage.slice(0, CUE_WINDOW) + '\n' + userMessage.slice(-CUE_WINDOW)
    : userMessage;
  if (omitNegated) {
    cue = cue.split(/[。！？；，,.!?;\n]/u)
      .filter(s => !/别提|不提|不要|跳过|略过|不再|别再|忽略|别管|不管|不想|先不|别写/.test(s)).join('\n');
  }
  let previous = '';
  for (const { segment, isWordLike } of wordSegmenter.segment(cue)) {
    // 分词器会把「密信」「玉玺」这类物名拆成单字；只拼相邻实字，不跨标点或虚词。
    const single = /^\p{Script=Han}$/u.test(segment) && !/[我你他她它的了着是有在给让把说问要写请呢吗吧]/u.test(segment);
    const word = single ? previous + segment : segment;
    previous = single ? segment : '';
    if (isWordLike && word.length >= 2 && !GENERIC_WORDS.has(word)) words.add(word);
  }
  return [...words];
}

export function rankByCue(fragments, words) {
  const scores = new Map();
  for (const fragment of fragments) {
    if (!fragment.cue) continue;
    const hits = words.filter((word) => fragment.cue.includes(word));
    if (hits.length) scores.set(fragment, hits.length);
  }
  return scores;
}
