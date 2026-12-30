// 联网请求的共用部分：超时、大小上限、字符集、跳转时逐跳检查地址。

import { lookup } from 'node:dns/promises';
import net from 'node:net';

import { isPublicAddress } from '../../../backend/utils/network-safety.js';

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const BROWSER_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.7',
};

// ponytail: 检查和真正连接之间域名仍可能换地址（DNS rebinding）。要堵死得给 undici 换自定义 connect，代理模式下又不适用。
async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`网址格式不对：${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只能打开 http / https 网址');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const blocked = () => { throw new Error('不能打开本机或内网地址'); };
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) blocked();
    return url;
  }
  if (!host.includes('.') || /\.(local|localhost|internal|lan|home\.arpa|ts\.net)$/i.test(host)) blocked();
  // 走代理时本机可能解析不了域名，解析失败就交给请求本身去报错
  const addresses = await lookup(host, { all: true }).catch(() => []);
  if (addresses.some(({ address }) => !isPublicAddress(address))) blocked();
  return url;
}

async function readBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 中文站点常见 GBK：先看响应头，再看页面里的 meta
function decode(bytes, contentType) {
  const declared = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
    ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(declared).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** 固定的搜索接口用：返回文本，非 2xx 报错。 */
export async function requestText(url, { headers, ...init } = {}) {
  const response = await fetch(url, { ...init, headers: { ...BROWSER_HEADERS, ...headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  return decode(await readBody(response), response.headers.get('content-type') ?? '');
}

/** 打开任意公网网页：每一跳都重新检查地址。返回 { url, type, text }。 */
export async function openPage(rawUrl) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2);
  let url = await assertPublicUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, { headers: BROWSER_HEADERS, redirect: 'manual', signal });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!next) {
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const type = response.headers.get('content-type') ?? '';
      return { url: url.href, type, text: decode(await readBody(response), type) };
    }
    await response.body?.cancel();
    url = await assertPublicUrl(new URL(next, url).href);
  }
  throw new Error('跳转次数过多');
}
