/* 样片的示例正文：任何世界都读得通，只换人物名字；不调用模型，也不保存。 */
export const HOURS = ['傍晚', '入夜', '深夜'];
export const TARGET = 11;

export function opening(name) {
  return [
    '你推开门的时候，雨刚停。灯还亮着，像是有人算准了你会在这个时候来。',
    `${name}没有回头，只把桌上的第二只杯子往你这边推了推。杯口还冒着热气。`,
    '“比说好的晚了一刻钟。”停了一会儿，又说，“坐吧。今晚要说的事，得说很久。”',
  ];
}

export function choicesFor(name) {
  return [
    {
      id: 'sit', label: '坐下，听下去',
      reply: ['椅子还是温的。在你之前，有人坐过这里。', `${name}顺着你的目光看了一眼，没有解释。“从头说的话，要从三年前那场火说起。”`],
    },
    {
      id: 'ask', label: '问起桌上那封没有署名的信',
      reply: ['信封没有封口，边角已经被翻得发软。', `“你终于看见它了。”${name}把灯芯拨亮了一点，“我还以为你会装作没看见。”`],
    },
    {
      id: 'steal', label: '趁对方倒茶，把信抽走', luck: true,
      win: ['水声盖住了纸声。信滑进袖口的时候，你闻到一点烧焦的味道。', `${name}放下茶壶，看了看空出来的桌面，什么也没说。`],
      lose: ['你的指尖刚碰到信封，一只手就按了上来。', `“想看，可以问。”${name}没有松手，“但你得先告诉我，是谁让你来的。”`],
    },
  ];
}

export function answerTo(name) {
  return [`${name}听完，很久没有说话。`, '窗外的雨又下了起来。这一次，谁也没有起身去关窗。'];
}

export function rollDie() {
  return 1 + Math.floor(Math.random() * 20);
}
