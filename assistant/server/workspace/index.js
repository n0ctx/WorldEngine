// 写卡助手工作区：把 read / create / update / edit / set_state / delete / find 分发到各类资源。
// 所有写入最终经 normalizeProposal → applyProposal 落库；这里只负责绑定会话。

import { readWorkspace, readWorkspaceMany } from './read.js';
import {
  createWorkspaceResources, updateWorkspaceResources, setWorkspaceStates, removeWorkspaceResources,
} from './write.js';
import { editWorkspaceResources } from './edit.js';
import { findWorkspaceResources } from './find.js';
import { withMechanics } from './mechanics.js';
import { setDesign } from './review-session.js';

export { CREATE_KINDS } from './write.js';
export { DICE_FIELDS } from './dice.js';
export { FIND_KINDS } from './find.js';
export { MAX_BATCH_ITEMS } from './limits.js';
export { PROOF_HEADER } from './design-review.js';

export function createWorkspace(context = {}) {
  const session = {
    worldId: context.worldId ?? null,
    characterId: context.characterId ?? null,
    // builtWorldId：这次对话里建过的世界，重发时沿用；reviewWorldId：这次运行里建的，写入后附机制检查
    builtWorldId: context.builtWorldId ?? null,
    reviewWorldId: null,
    // 这次运行里搜到的网址、有没有读过网页，新建了哪些资源，以及用户说过的话：决定能打开哪些网址、能直接删除什么
    webSources: new Set(),
    usedWeb: false,
    created: new Set(),
    userText: context.userText ?? (() => ''),
  };
  return {
    session,
    read: (rawRef, options) => readWorkspace(session, rawRef, options),
    readMany: (refs) => readWorkspaceMany(session, refs),
    create: (kind, data, world) => withMechanics(session, () => createWorkspaceResources(session, [{ kind, data }], world)),
    createMany: (items, world) => withMechanics(session, () => createWorkspaceResources(session, items, world)),
    update: (rawRef, data) => withMechanics(session, () => updateWorkspaceResources(session, [{ ref: rawRef, data }])),
    updateMany: (items) => withMechanics(session, () => updateWorkspaceResources(session, items)),
    edit: (rawRef, field, oldText, newText) => withMechanics(session, () => editWorkspaceResources(session, [{ ref: rawRef, edits: [{ field, old_text: oldText, new_text: newText }] }])),
    editMany: (rawRef, edits) => withMechanics(session, () => editWorkspaceResources(session, [{ ref: rawRef, edits }])),
    editAll: (groups) => withMechanics(session, () => editWorkspaceResources(session, groups)),
    setState: (rawRef, values) => withMechanics(session, () => setWorkspaceStates(session, [{ ref: rawRef, values }])),
    setStateMany: (items) => withMechanics(session, () => setWorkspaceStates(session, items)),
    remove: (rawRef) => withMechanics(session, () => removeWorkspaceResources(session, [rawRef])),
    removeMany: (refs) => withMechanics(session, () => removeWorkspaceResources(session, refs)),
    // 从零搭世界时写的总案：只留在这次运行里，供机制检查对照
    setDesign: (design, forNewWorld) => setDesign(session, design, forNewWorld),
    reviseDesign: () => withMechanics(session, () => '总案已更新'),
    find: (query, options) => findWorkspaceResources(session, query, options),
  };
}
