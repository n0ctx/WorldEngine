import quay from './art/quay.webp';
import archive from './art/archive.webp';
import lettering from './art/lettering.webp';
import paper from './art/ledger.webp';
import portrait from './art/portrait.webp';
import city from './art/city.webp';

// Fixtures supply content and optional media, never their own components or selectors.
export const samples = [
  {
    id: 'everyday', genre: '现代日常', name: '星期三的洗衣店', palette: 'day', accent: '#874323', type: 'humanist',
    place: '南街 · 星期三 · 下午四点', scene: '南街洗衣店 · 靠窗的长凳', enter: '推门进去',
    intro: '还有七分钟，衣服就烘干了。\n玻璃上贴着一张转租告示。',
    cast: [
      { name: '阿棠', description: '洗衣店里最后一个值班的人', story: '她把客人落下的东西按颜色收进抽屉。只有那条蓝围巾，一直挂在门边。', voice: '说起自己时常常改口，用“我们店”代替“我”。' },
      { name: '周叔', description: '隔壁修鞋摊的老板', story: '每个星期三，他都留两枚硬币给来洗校服的小孩。', voice: '报时间总要快五分钟。' },
    ],
    turns: ['烘干机里的拉链一圈圈敲着玻璃。阿棠坐在窗台上，拿指甲刮告示底下的旧胶带。\n\n“你还记得我们是哪年搬来的吗？”', '我把洗衣篮挪开，给她让出半张长凳。', '她没坐下，只把那条褪了色的蓝围巾递过来。围巾一头打了个很紧的结。'],
    clue: '解开围巾上的结', discovery: '两枚一块钱的硬币滚到地上。一枚被磨得发亮，另一枚上面贴着一颗歪歪扭扭的星星。',
    choices: [
      ['把星星给她看', '我把有星星的那枚放在她掌心。', '“这是你贴的。”她终于坐了下来。“那年我们才上二年级。”'],
      ['再洗一回', '我把两枚硬币投进了三号机。', '机器嗡地一响。她看看我，又看看空空的滚筒，笑得差点从窗台上掉下来。'],
    ],
  },
  {
    id: 'mountain', genre: '东方仙侠', name: '山中无历日', palette: 'mist', accent: '#28594d', type: 'serif', portrait,
    place: '洞庭 · 白露 · 卯时', scene: '君山渡口 · 芦花深处', enter: '拜见渡客',
    intro: '师父说，天亮之前会有人来接我。\n可湖面上连一条船也没有。',
    cast: [
      { name: '吕道人', description: '不肯上岸的渡客', story: '三十年前他在湖底埋下一柄剑，等人来问渡。', voice: '答非所问，偶尔借一句旧诗点破来意。' },
      { name: '青芜', description: '守渡的师姐', story: '她守了七年渡口，唯独今晨没有来。', voice: '话少，教人剑诀只说一遍。' },
    ],
    turns: ['晨雾从湖心散开。一个道人盘坐在水上，袖口却是干的。\n\n「带了船钱么？」', '我解下腰间的剑，横在膝前。', '道人摇头。剑鞘里忽有水声，一下一下，如浪拍岸。'],
    clue: '拔剑三寸', discovery: '鞘里并没有剑。半片青芦叶贴在掌心，叶脉上刻着师姐的名字。',
    choices: [
      ['以叶为舟', '我把芦叶放在水上。', '叶尖一沉，载着两个人影向湖心去了。我低头一看，水里已没有自己的倒影。'],
      ['问师姐下落', '我攥紧芦叶，问他青芜何在。', '「她把船钱替你付过了。」道人抬袖，湖面上现出一条直通水底的石阶。'],
    ],
  },
  {
    id: 'signal', genre: '未来都市', name: '夜班信号 / NIGHT SHIFT', palette: 'night', accent: '#9ccfff', type: 'technical', cover: city,
    credit: 'Good Night City · Joseph Chan · CC BY 3.0 · 转码及裁切', source: 'https://commons.wikimedia.org/wiki/File:Good_Night_City_(179850637).jpeg',
    place: '九龙 · 2087.06.12 · 03:17', scene: '中继站 09 · 夜班席位', enter: '接入中继站',
    intro: '全城的广告屏同时熄灭了两秒。\n复明后，每一块都在显示你的名字。',
    cast: [
      { name: '岑九', description: '通宵班信号修复员', story: '她的工作是把失踪的两秒补回去。今晚她头一次拒绝了工单。', voice: '习惯先报坐标，再说发生了什么。' },
      { name: '应答机 04', description: '停用的气象广播', story: '暴雨之后，它开始播报明天的失物招领。', voice: '尾音被定时器整齐截断。' },
    ],
    turns: ['耳机里有人在倒数。数到一的时候，岑九切断了外线。\n\n“别看屏幕。听。”', '我把监听频率调到她的频道。', '电流声底下是我的声音，比我刚才说过的话快了半拍。'],
    clue: '回放断电前两秒', discovery: '一条还没有发出的语音躺在发件箱里。收件人是九年前的我。',
    choices: [
      ['放行语音', '我按下发送。', '城市再一次暗了下来。有人在耳机里问：“九年后，雨停了吗？”'],
      ['拔掉光纤', '我拔掉值班席下的光纤。', '我的声音从门外传来：“我就知道你会选这个。”'],
    ],
  },
  {
    id: 'harbor', genre: '雾港悬疑', name: '雾港来信', palette: 'dusk', accent: '#f2cd89', type: 'serif', cover: quay, backdrop: archive, lettering, paper,
    place: '旧港区 · 十一月十七日 · 退潮前', scene: '港务局二楼 · 档案室', enter: '走进档案室',
    intro: '末班渡船已经离岸。\n港务局的二楼，还亮着一盏灯。',
    cast: [
      { name: '艾琳·霍尔', description: '港务局档案管理员', story: '她在旧港区长大。父亲失踪的那年，她接手了灯塔的航海日志。每到月末，她都会把最后一页撕下来，折好，藏进大衣的夹层。', voice: '她从不直接说出日期，总是用潮汐来记事。' },
      { name: '维克多', description: '最后一班渡船的船长', story: '十二年前，他把一位乘客送到了海图上没有标记的小岛。那人付了往返的船钱。', voice: '说话很慢。遇到难答的问题，就低头卷一支烟。' },
    ],
    turns: ['雨已经停了。艾琳坐在镜子前，膝上搁着一封还没拆的信。\n\n「你听见了吗？」', '我走到她身旁，顺着她的视线望去。', '镜子里，背后那扇玻璃柜门轻轻颤了一下。\n\n笃。笃。停了一会儿，又是两声。'],
    clue: '拉开身后的柜门', discovery: '一只金属发条鸟歪倒在柜子里。它的喙又敲了一下玻璃。翅膀下压着半张渡船票，背面是艾琳的字迹。',
    artifact: ['旧港轮渡', '回程 · 潮汐岛至旧港', '№ 0174'], rewind: '回到拿起船票之前',
    choices: [
      ['拿起船票，准备询问艾琳', '我把船票递给艾琳，等她开口。', '艾琳把信翻过来。信封背面的缺口，和船票的撕痕严丝合缝。\n\n「父亲买的是往返票。」她吹灭了蜡烛。「走吧，去接他。」'],
      ['先收起船票', '我悄悄收起船票。', '我把船票收进口袋。发条鸟突然开口，声音沙哑得像个老人。\n\n「艾琳，告诉维克多，回程不用等我了。」'],
    ],
  },
];
