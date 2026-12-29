import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const exclusive = { flag: 'wx', mode: 0o600 };
export const digest = data => createHash('sha256').update(data).digest('hex');
export const stat = file => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
export const remove = file => fs.rmSync(file, { force: true });

export function fileDigest(file) {
  const info = stat(file);
  if (!info) return null;
  return info.isFile() ? digest(fs.readFileSync(file)) : 'not-file';
}
