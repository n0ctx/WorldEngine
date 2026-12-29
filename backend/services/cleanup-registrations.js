// server.js 启动时注册删除钩子。世界的文件清单需在级联删除前读取，删除成功后才执行。
import fs from 'node:fs';
import path from 'node:path';
import { registerOnDelete } from '../utils/cleanup-hooks.js';
import { createLogger } from '../utils/logger.js';
import { DATA_ROOT, UPLOADS_DIR } from '../utils/data-dir.js';
import { unlinkUploadFile, unlinkUploadFiles } from '../utils/file-cleanup.js';
import { deleteDiaryDir } from '../memory/diary-generator.js';
import {
  getAttachmentsByMessageId,
  getAttachmentsBySessionId,
  getAttachmentsByCharacterId,
  listAttachmentReferences,
} from '../db/queries/messages.js';
import {
  getCharacterById,
  getSessionIdsByCharacterId,
  getSessionIdsByWorldId,
} from '../db/queries/characters.js';
import { listVersionAttachmentReferences } from '../db/queries/story-versions.js';
import { listWorldImageReferences } from '../db/queries/worlds.js';

registerOnDelete('message', async (mid) => {
  const files = getAttachmentsByMessageId(mid);
  if (!files.length) return;
  const archived = new Set(listVersionAttachmentReferences().map(r => fileKey(r.file)));
  await unlinkUploadFiles(files.filter(file => !archived.has(fileKey(file))));
});

registerOnDelete('session', async (sid) => {
  await unlinkUploadFiles(getAttachmentsBySessionId(sid));
  await cleanupVersions(new Set([sid]));
});

registerOnDelete('character', async (cid) => {
  await unlinkUploadFiles(getAttachmentsByCharacterId(cid));
  await cleanupVersions(new Set(getSessionIdsByCharacterId(cid)));
});

registerOnDelete('character', async (cid) => {
  const ch = getCharacterById(cid);
  await unlinkUploadFile(ch?.avatar_path);
});

registerOnDelete('session', async (sid) => {
  deleteDiaryDir(sid);
});
registerOnDelete('character', async (cid) => {
  for (const sid of getSessionIdsByCharacterId(cid)) deleteDiaryDir(sid);
});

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

async function cleanupVersions(ids) {
  const archived = listVersionAttachmentReferences();
  const keep = new Set(archived.filter(r => !ids.has(r.sessionId)).map(r => fileKey(r.file)));
  for (const ref of archived) {
    if (ids.has(ref.sessionId) && ownsAttachment(ref) && !keep.has(fileKey(ref.file)) && isRegularUpload(ref.file)) {
      await unlinkUploadFile(ref.file);
    }
  }
}

export function prepareWorldCleanup(worldId) {
  const sessions = new Set(getSessionIdsByWorldId(worldId));
  const owned = new Set();
  const shared = new Set();
  for (const image of listWorldImageReferences()) {
    if (image.world_id !== worldId) {
      if (typeof image.file === 'string') shared.add(fileKey(image.file));
    } else if (ownsImage(image)) owned.add(image.file);
  }
  for (const attachment of [...listAttachmentReferences(), ...listVersionAttachmentReferences()]) {
    if (!sessions.has(attachment.sessionId)) shared.add(fileKey(attachment.file));
    else if (ownsAttachment(attachment)) owned.add(attachment.file);
  }

  return async () => {
    const daily = path.join(DATA_ROOT, 'daily');
    if (isRealDirectory(daily)) {
      for (const id of sessions) {
        if (SAFE_ID.test(id) && isRealDirectory(path.join(daily, id))) deleteDiaryDir(id);
      }
    }
    if (!isRealDirectory(UPLOADS_DIR)) return;
    for (const file of owned) {
      if (!shared.has(fileKey(file)) && isRegularUpload(file)) await unlinkUploadFile(file);
    }
  };
}
