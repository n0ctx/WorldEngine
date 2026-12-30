import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../utils/logger.js';
import { DATA_ROOT, UPLOADS_DIR } from '../utils/data-dir.js';
import { unlinkUploadFile } from '../utils/file-cleanup.js';
import { deleteDiaryDir } from '../memory/diary-generator.js';
import { hasDeleteObservers, runOnDelete } from '../utils/cleanup-hooks.js';
import { anyMessagesRemain, listDeletedSessionMessages, listAttachmentReferences } from '../db/queries/messages.js';
import { listVersionAttachmentReferences } from '../db/queries/story-versions.js';
import { listWorldImageReferences } from '../db/queries/worlds.js';
import { withSessionStateTransaction } from '../db/queries/session-state-batch.js';
import { deleteSessionStreamTasks } from '../db/queries/session-stream-tasks.js';
import { clearStoryStream } from './session-stream-task-store.js';

const log = createLogger('cleanup');
const SAFE_ID = /^[\w-]+$/;

// 导入图片以 id 命名；上传的封面和玩家头像另有前缀。不能仅凭路径在 uploads 下就认领文件。
function ownsImage({ file, id, prefix }) {
  if (!SAFE_ID.test(id) || typeof file !== 'string') return false;
  const ext = path.extname(file);
  if (!/^\.[\w+-]+$/.test(ext)) return false;
  return file === `avatars/${id}${ext}` || file === `avatars/${prefix}${id}${ext}`;
}

function ownsAttachment({ file, id }) {
  const base = `attachments/${id}_`;
  return SAFE_ID.test(id) && file.startsWith(base) && /^\d+\.\w+$/.test(file.slice(base.length));
}

function fileKey(file) {
  return path.resolve(UPLOADS_DIR, file.replaceAll('\\', '/')).toLowerCase();
}

// lstat 不跟随符号链接。数据库已删除，无法核实归属就跳过该项，继续清理其它文件。
function fileInfo(target) {
  try {
    return fs.lstatSync(target, { throwIfNoEntry: false });
  } catch (error) {
    log.warn(`world.cleanup.stat  ${error.code}`);
    return undefined;
  }
}

function isRealDirectory(dir) {
  return fileInfo(dir)?.isDirectory();
}

function isRegularUpload(file) {
  const absolute = path.join(UPLOADS_DIR, file);
  return isRealDirectory(path.dirname(absolute)) && fileInfo(absolute)?.isFile();
}

function* attachments() {
  yield* listAttachmentReferences();
  yield* listVersionAttachmentReferences();
}

function collectFiles({ sessions, worldId, avatar, messages }) {
  const owned = new Set();
  if (worldId) {
    for (const image of listWorldImageReferences()) {
      if (image.world_id === worldId && ownsImage(image)) owned.add(image.file);
    }
  }
  // 旧头像不一定按卡片 ID 命名。
  if (typeof avatar === 'string' && /^avatars\/[\w.-]+\.[\w+-]+$/.test(avatar)) owned.add(avatar);
  for (const ref of attachments()) {
    if ((messages ? messages.has(ref.id) : sessions.has(ref.sessionId)) && ownsAttachment(ref)) owned.add(ref.file);
  }
  return owned;
}

// 以提交后仍存活的引用为准。跨会话共享及仅在旧版本中出现的附件同样保留。
async function releaseFiles(files) {
  if (!files.size || !isRealDirectory(UPLOADS_DIR)) return;
  const live = new Set();
  for (const { file } of attachments()) live.add(fileKey(file));
  for (const { file } of listWorldImageReferences()) {
    if (typeof file === 'string') live.add(fileKey(file));
  }
  await Promise.all([...files].filter(file => !live.has(fileKey(file)) && isRegularUpload(file)).map(unlinkUploadFile));
}

export function releaseDiaries(sessions) {
  const daily = path.join(DATA_ROOT, 'daily');
  if (!isRealDirectory(daily)) return;
  for (const id of sessions) {
    if (SAFE_ID.test(id) && isRealDirectory(path.join(daily, id))) deleteDiaryDir(id);
  }
}

// 范围、候选资源及数据库变更在同一同步事务中确定。截断消息不删除整个日记目录。
export async function commitDeletion(resolveScope, change) {
  const { scope, files, result, notifications } = withSessionStateTransaction(() => {
    const scope = resolveScope();
    const files = collectFiles(scope);
    const notifications = scope.messages ?? (hasDeleteObservers('message') ? listDeletedSessionMessages(scope.sessions) : []);
    deleteSessionStreamTasks([...scope.sessions]);
    const result = change(scope);
    const incomplete = scope.messages ? anyMessagesRemain(scope.messages) : result?.changes !== 1;
    if (incomplete) throw new Error('未能完整删除，已保留原数据');
    return { scope, files, result, notifications };
  });
  for (const id of scope.sessions) clearStoryStream(id);
  try {
    if (!scope.messages) releaseDiaries(scope.sessions);
    await releaseFiles(files);
  } catch (error) {
    // 已提交的删除不能因孤立文件清理失败而被报告为可重试。
    log.warn(`delete.cleanup  ${error.message}`);
  }
  if (hasDeleteObservers('message')) {
    for (const id of notifications) await runOnDelete('message', id);
  }
  if (!scope.messages && hasDeleteObservers('session')) {
    for (const id of scope.sessions) await runOnDelete('session', id);
  }
  return result;
}
