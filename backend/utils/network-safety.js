import net from 'node:net';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
const LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio', 'llamacpp']);

function isPrivateIpv4(hostname) {
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
    return false;
  }

  return parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 169 && parts[1] === 254);
}

function isBlockedIpv6(hostname) {
  const normalized = hostname.toLowerCase();
  return normalized === '::1' ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd');
}

function isBlockedRemoteHostname(hostname) {
  const lowered = hostname.toLowerCase();
  if (LOCAL_HOSTNAMES.has(lowered) || lowered.endsWith('.local')) {
    return true;
  }

  const ipVersion = net.isIP(lowered);
  if (ipVersion === 4) {
    return isPrivateIpv4(lowered);
  }
  if (ipVersion === 6) {
    return isBlockedIpv6(lowered);
  }

  return false;
}

export function validateModelFetchBaseUrl(provider, baseUrl) {
  if (!baseUrl) {
    return '';
  }

  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Base URL 格式不合法');
  }

  const normalized = parsed.toString().replace(/\/+$/, '');
  const hostname = parsed.hostname.toLowerCase();
  const rawHostname = hostname.replace(/^\[|\]$/g, '');

  if (LOCAL_PROVIDERS.has(provider)) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('本地 provider 的 Base URL 只支持 http/https');
    }
    if (!LOCAL_HOSTNAMES.has(rawHostname)) {
      throw new Error('本地 provider 的 Base URL 仅允许 localhost / 127.0.0.1 / ::1');
    }
    return normalized;
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('远程 provider 的 Base URL 必须使用 https');
  }

  if (isBlockedRemoteHostname(rawHostname)) {
    throw new Error('远程 provider 的 Base URL 不允许指向本机或私有网络');
  }

  return normalized;
}

// 抓取用户或模型给的网址时不许碰的地址段。198.18.0.0/15 不在内：代理软件的 fake-IP 模式会把公网域名解析到那里。
const NON_PUBLIC = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) NON_PUBLIC.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  // 里面还包着一个 IPv4 的过渡地址，可能指回内网
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2002::', 16],
]) {
  NON_PUBLIC.addSubnet(address, prefix, 'ipv6');
}

/** 是不是公网地址。IPv4 映射的 IPv6（::ffff:127.0.0.1）按里面的 IPv4 判断。 */
export function isPublicAddress(address) {
  const version = net.isIP(address);
  return version !== 0 && !NON_PUBLIC.check(address, version === 6 ? 'ipv6' : 'ipv4');
}
