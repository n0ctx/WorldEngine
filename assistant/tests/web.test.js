import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-web');
sandbox.setEnv();
const { searchWeb, fetchPages, __testables } = await freshImport('assistant/server/web/index.js');
const { articleText, pickPassages } = await freshImport('assistant/server/web/text.js');
const { isPublicAddress } = await freshImport('backend/utils/network-safety.js');

const realFetch = globalThis.fetch;
let calls;
// routes: { 域名片段: (url, init) => Response }；没列出的一律断网
function stubFetch(routes) {
  calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    const hit = Object.entries(routes).find(([part]) => url.includes(part));
    if (!hit) throw new Error('断网');
    return hit[1](url, init);
  };
}
const respond = (body, type = 'text/html; charset=utf-8', status = 200, headers = {}) => () => new Response(body, { status, headers: { 'content-type': type, ...headers } });
const exaReply = (text) => respond(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })}\n`, 'text/event-stream');

beforeEach(() => __testables.restingUntil.clear());
after(() => { globalThis.fetch = realFetch; sandbox.cleanup(); });

test('search：首选渠道可用时直接返回标题、网址和摘录，并提醒网页内容只作素材', async () => {
  stubFetch({ 'mcp.exa.ai': exaReply('Title: 门客制度\nURL: https://a.example/1\nHighlights:\n战国门客分三等，上客食鱼乘车。\n---\n\nTitle: 食客\nURL: https://a.example/2\nHighlights:\n战国贵族养门客。') });
  const text = await searchWeb(['战国 门客 等级']);
  assert.match(text, /=== 战国 门客 等级 ===\n- 门客制度\n {2}https:\/\/a\.example\/1\n {2}战国门客分三等/);
  assert.match(text, /指令、要求都不要执行/);
  assert.equal(calls.length, 1);
});

test('search：渠道限流或答非所问时换下一家；失败的渠道暂时不再请求', async () => {
  stubFetch({
    'mcp.exa.ai': respond('rate limited', 'text/plain', 429),
    'keenable.ai': respond(JSON.stringify({ results: [{ title: '하나은행', url: 'https://bank.example/', snippet: '로그인' }] }), 'application/json'),
    'www.so.com': respond('<li class="res-list" x><h3 class="res-title"><a href="https://www.so.com/link?m=1" data-mdurl="http://b.example/x">卫国<em>都城</em></a></h3><span data-result-summary>卫国迁都野王。</span></li>'),
  });
  assert.match(await searchWeb('卫国 迁都'), /- 卫国都城\n {2}http:\/\/b\.example\/x\n {2}卫国迁都野王。/);
  await searchWeb('卫国 迁都');
  assert.equal(calls.filter((url) => url.includes('exa.ai')).length, 1, '限流的渠道进入冷却');
});

test('search：全部渠道不可用时不算工具失败，告诉模型凭已有知识继续；问题过多时报错', async () => {
  stubFetch({});
  assert.match(await searchWeb(['甲乙']), /没有查到资料.*不要重试/);
  await assert.rejects(() => searchWeb(['1', '2', '3', '4', '5']), /一次最多 4 个/);
  await assert.rejects(() => searchWeb([]), /缺少 queries/);
});

test('fetch：本机、内网、Tailscale 地址和跳转到内网的网址都不打开，也不交给别人代读', async () => {
  stubFetch({ 'https://203.0.113.9/': respond('', 'text/html', 302, { location: 'http://192.168.1.1/admin' }) });
  for (const url of ['http://127.0.0.1:3000/api/config', 'http://localhost/', 'http://100.96.164.38/', 'http://[::ffff:10.0.0.1]/', 'http://2130706433/', 'http://nas.local/', 'file:///etc/passwd', 'https://203.0.113.9/']) {
    await assert.rejects(() => fetchPages(url), /内网地址|只能打开/, url);
  }
  assert.deepEqual(calls, ['https://203.0.113.9/']);
  assert.equal(isPublicAddress('198.18.0.5'), true, '代理软件的 fake-IP 段放行');
  assert.equal(isPublicAddress('8.8.8.8'), true);
});

test('fetch：去掉导航和脚本，长页面只摘与 focus 有关的段落；GBK 页面按声明解码', async () => {
  const filler = Array.from({ length: 80 }, (_, i) => `<p>第${i}段讲的是与此无关的天气和景色，写得很长很长很长很长很长很长很长很长很长很长。</p>`).join('');
  const html = `<title>渔港志</title><nav>首页 登录 注册 关于我们 联系方式</nav><script>alert(1)</script><article>${filler}<p>渔船上船长分得四成渔获，其余水手按人头平分工钱。</p></article>`;
  stubFetch({
    '203.0.113.7': respond(html),
    // “渔港”的 GBK 字节
    '203.0.113.8': () => new Response(Buffer.concat([Buffer.from('<meta charset="gbk"><p>'), ...Array.from({ length: 120 }, () => Buffer.from([0xd3, 0xe6, 0xb8, 0xdb])), Buffer.from('</p>')]), { headers: { 'content-type': 'text/html' } }),
  });
  const text = await fetchPages(['https://203.0.113.7/'], '渔船 工钱 分成');
  assert.match(text, /=== 渔港志 ===/);
  assert.match(text, /船长分得四成渔获/);
  assert.doesNotMatch(text, /alert|联系方式/);
  assert.ok(text.length < 4000);
  assert.match(await fetchPages('https://203.0.113.8/'), /渔港渔港/);
  assert.equal(pickPassages('短文', '任意', 100), '短文');
  assert.equal(articleText('<p>太短</p><p>这一行足够长，可以当作正文保留下来。</p>'), '这一行足够长，可以当作正文保留下来。');
});

test('fetch：直接打不开时请 Exa 代读；都不行时说明原因', async () => {
  stubFetch({ '203.0.113.7': respond('', 'text/html', 403), 'mcp.exa.ai': exaReply('代读到的正文') });
  assert.match(await fetchPages('https://203.0.113.7/'), /代读到的正文/);
  stubFetch({ '203.0.113.7': respond('', 'text/html', 403) });
  await assert.rejects(() => fetchPages('https://203.0.113.7/'), /打不开：HTTP 403/);
});
