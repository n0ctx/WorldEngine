// 写卡助手工作区：把 read / create / update / edit / set_state / delete / find 分发到各类资源。
// 所有写入最终经 normalizeProposal → applyProposal 落库；这里只负责绑定会话。

import { readWorkspace, readWorkspaceMany } from './read.js';
import {
  createWorkspaceResources, updateWorkspaceResources, setWorkspaceStates, removeWorkspaceResources,
} from './write.js';
import { editWorkspaceResource } from './edit.js';
import { findWorkspaceResources } from './find.js';
import { withMechanics } from './mechanics.js';

export { CREATE_KINDS } from './write.js';
export { DICE_FIELDS } from './dice.js';
export { FIND_KINDS } from './find.js';
export { MAX_BATCH_ITEMS } from './limits.js';

export function createWorkspace(context = {}) {
  const session = {
    worldId: context.worldId ?? null,
    characterId: context.characterId ?? null,
    // builtWorldId：这次对话里建过的世界，重发时沿用；reviewWorldId：这次运行里建的，写入后附机制检查
    builtWorldId: context.builtWorldId ?? null,
    reviewWorldId: null,
  };
  return {
    session,
    read: (rawRef, options) => readWorkspace(session, rawRef, options),
    readMany: (refs) => readWorkspaceMany(session, refs),
    create: (kind, data, world) => withMechanics(session, () => createWorkspaceResources(session, [{ kind, data }], world)),
    createMany: (items, world) => withMechanics(session, () => createWorkspaceResources(session, items, world)),
    update: (rawRef, data) => withMechanics(session, () => updateWorkspaceResources(session, [{ ref: rawRef, data }])),
    updateMany: (items) => withMechanics(session, () => updateWorkspaceResources(session, items)),
    edit: (rawRef, field, oldText, newText) => withMechanics(session, () => editWorkspaceResource(session, rawRef, [{ field, old_text: oldText, new_text: newText }])),
    editMany: (rawRef, edits) => withMechanics(session, () => editWorkspaceResource(session, rawRef, edits)),
    setState: (rawRef, values) => withMechanics(session, () => setWorkspaceStates(session, [{ ref: rawRef, values }])),
    setStateMany: (items) => withMechanics(session, () => setWorkspaceStates(session, items)),
    remove: (rawRef) => withMechanics(session, () => removeWorkspaceResources(session, [rawRef])),
    removeMany: (refs) => withMechanics(session, () => removeWorkspaceResources(session, refs)),
    // 从零搭世界时写的总案：只留在这次运行里，供机制检查对照
    setDesign: (design) => { session.design = { ...session.design, ...design }; },
    find: (query, options) => findWorkspaceResources(session, query, options),
  };
}
