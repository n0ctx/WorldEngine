import { request } from './request.js';

export function listDice(worldId) {
  return request(`/api/worlds/${worldId}/dice`);
}

export function createDie(worldId, data) {
  return request(`/api/worlds/${worldId}/dice`, { method: 'POST', body: JSON.stringify(data) });
}

export function updateDie(id, patch) {
  return request(`/api/dice/${id}`, { method: 'PUT', body: JSON.stringify(patch) });
}

export function deleteDie(id) {
  return request(`/api/dice/${id}`, { method: 'DELETE' });
}

export function reorderDice(worldId, orderedIds) {
  return request(`/api/worlds/${worldId}/dice/reorder`, { method: 'PUT', body: JSON.stringify({ orderedIds }) });
}
