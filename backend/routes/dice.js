/**
 * 骰子配置路由
 *
 * GET/POST   /api/worlds/:worldId/dice
 * PUT        /api/worlds/:worldId/dice/reorder
 * PUT/DELETE /api/dice/:id
 */

import { Router } from 'express';
import { createDie, deleteDie, DIE_NOT_FOUND, listDice, reorderDice, updateDie } from '../services/dice.js';
import { getWorldById } from '../services/worlds.js';
import { assertExists, sendValidationError } from '../utils/route-helpers.js';
import { createLogger } from '../utils/logger.js';

const router = Router();
const log = createLogger('dice', 'cyan');

function reject(res, err, id) {
  return sendValidationError(res, err, { log, ns: 'dice', notFoundMessage: DIE_NOT_FOUND, id });
}

router.get('/worlds/:worldId/dice', (req, res) => {
  if (!assertExists(res, getWorldById(req.params.worldId), '世界不存在')) return;
  res.json(listDice(req.params.worldId));
});

router.post('/worlds/:worldId/dice', (req, res) => {
  if (!assertExists(res, getWorldById(req.params.worldId), '世界不存在')) return;
  try {
    res.status(201).json(createDie(req.params.worldId, req.body ?? {}));
  } catch (err) {
    reject(res, err);
  }
});

router.put('/worlds/:worldId/dice/reorder', (req, res) => {
  const { orderedIds } = req.body ?? {};
  if (!Array.isArray(orderedIds) || orderedIds.some((id) => typeof id !== 'string')) {
    return reject(res, new Error('orderedIds 必须是骰子 ID 数组'));
  }
  reorderDice(req.params.worldId, orderedIds);
  res.json({ success: true });
});

router.put('/dice/:id', (req, res) => {
  try {
    res.json(updateDie(req.params.id, req.body ?? {}));
  } catch (err) {
    reject(res, err, req.params.id);
  }
});

router.delete('/dice/:id', (req, res) => {
  deleteDie(req.params.id);
  res.status(204).end();
});

export default router;
