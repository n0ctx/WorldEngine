import { request } from './request.js';

function versionsPath({ sessionId, worldId }) {
  const base = worldId ? `/api/worlds/${worldId}/writing-sessions` : '/api/sessions';
  return `${base}/${sessionId}/versions`;
}

export async function listStoryVersions(session) {
  const { versions } = await request(versionsPath(session), {}, '加载故事版本失败');
  return versions;
}

export function forkStory(session, messageId, label) {
  return request(`${versionsPath(session)}/fork`, {
    method: 'POST', body: JSON.stringify({ messageId, label: label.trim() || undefined }),
  }, '创建分支失败');
}

export function switchStoryVersion(session, versionId) {
  return request(`${versionsPath(session)}/switch`, {
    method: 'POST', body: JSON.stringify({ versionId }),
  }, '切换版本失败');
}
