// 不用注册、不用填 Key 的搜索渠道，按结果质量排序。每个渠道：(query, limit, signal) => [{ title, url, snippet }]。
// 做法参考 pi-web-access（MIT）的免钥 Exa / Keenable / DuckDuckGo。

import { AnsweredError, requestText } from './http.js';
import { decodeEntities, plainText } from './text.js';

const EXA_URL = 'https://mcp.exa.ai/mcp';
const json = (body) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

/** Exa 的免钥接口是 MCP：一次请求，回 SSE 或 JSON，正文在 result.content 里 */
export async function callExa(name, args, signal) {
  const request = json({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  request.headers.accept = 'application/json, text/event-stream';
  const raw = await requestText(EXA_URL, { ...request, signal });
  const payload = raw.split(/\r?\n/).map((line) => line.replace(/^data:\s*/, '')).find((line) => line.startsWith('{') && /"result"|"error"/.test(line));
  const { result, error } = JSON.parse(payload ?? '{}');
  const text = (result?.content ?? []).map((part) => part.text ?? '').join('\n').trim();
  if (error || result?.isError) throw new AnsweredError((error?.message ?? text).slice(0, 120));
  return text;
}

async function exa(query, limit, signal) {
  const text = await callExa('web_search_exa', { query, numResults: limit }, signal);
  return text.split(/(?:^|\n)(?=Title: )/).map((block) => ({
    title: /^Title: (.*)/.exec(block)?.[1] ?? '',
    url: /^URL: (.*)/m.exec(block)?.[1] ?? '',
    snippet: (/(?:Highlights|Text|Summary):\s*([\s\S]*)/.exec(block)?.[1] ?? '').replace(/\n-{3,}\s*$/, ''),
  }));
}

async function keenable(query, limit, signal) {
  const request = json({ query, max_results: limit, snippet_max_length: 500 });
  request.headers['x-keenable-title'] = 'card-assistant';
  const data = JSON.parse(await requestText('https://api.keenable.ai/v1/search/public', { ...request, signal }));
  return (data.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.snippet || r.description }));
}

async function so360(query, limit, signal) {
  const html = await requestText(`https://www.so.com/s?q=${encodeURIComponent(query)}`, { signal });
  return html.split(/<li class="res-list"/).slice(1).map((block) => {
    const link = /<h3[^>]*res-title[^>]*>\s*<a([^>]*)>([\s\S]*?)<\/a>/.exec(block);
    const url = /data-mdurl="([^"]+)"/.exec(link?.[1] ?? '')?.[1] ?? /href="([^"]+)"/.exec(link?.[1] ?? '')?.[1] ?? '';
    return {
      title: plainText(link?.[2]),
      url: /^https?:\/\/(www|ai)\.so\.com\//.test(url) ? '' : decodeEntities(url),
      snippet: plainText(/data-result-summary[^>]*>([\s\S]*?)<\/span>/.exec(block)?.[1]),
    };
  });
}

// 国际版必应对免钥请求返回不相干的结果，只用中国版
async function bingCn(query, limit, signal) {
  const xml = await requestText(`https://cn.bing.com/search?format=rss&q=${encodeURIComponent(query)}`, { signal });
  const tag = (block, name) => plainText(decodeEntities(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)?.[1] ?? ''));
  return xml.split('<item>').slice(1).map((block) => ({ title: tag(block, 'title'), url: tag(block, 'link'), snippet: tag(block, 'description') }));
}

async function wikipedia(query, limit, signal) {
  const lang = /[\u3400-\u9fff]/.test(query) ? 'zh' : 'en';
  const params = new URLSearchParams({
    action: 'query', generator: 'search', gsrsearch: query, gsrlimit: String(limit), prop: 'extracts|info',
    exintro: '1', explaintext: '1', exchars: '500', exlimit: 'max', inprop: 'url', format: 'json', ...(lang === 'zh' ? { variant: 'zh-cn' } : {}),
  });
  const data = JSON.parse(await requestText(`https://${lang}.wikipedia.org/w/api.php?${params}`, { signal }));
  return Object.values(data.query?.pages ?? {}).sort((a, b) => a.index - b.index)
    .map((page) => ({ title: page.title, url: page.fullurl, snippet: page.extract }));
}

async function duckduckgo(query, limit, signal) {
  const html = await requestText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { signal });
  return html.split('result__body').slice(1).map((block) => {
    const link = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const target = /[?&]uddg=([^&]+)/.exec(link?.[1] ?? '')?.[1];
    return {
      title: plainText(link?.[2]),
      url: target ? decodeURIComponent(target) : link?.[1] ?? '',
      snippet: plainText(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1]),
    };
  });
}

export const CHANNELS = [
  { name: 'Exa', search: exa },
  { name: 'Keenable', search: keenable },
  { name: '360 搜索', search: so360 },
  { name: '必应中国', search: bingCn },
  { name: '维基百科', search: wikipedia },
  { name: 'DuckDuckGo', search: duckduckgo },
];
