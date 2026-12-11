import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

export function resolveUploadRoot(uploadDir: string = config.UPLOAD_DIR): string {
  return path.resolve(uploadDir);
}

export async function saveUserFile(
  userId: string,
  extension: string,
  buffer: Buffer,
  uploadDir: string = config.UPLOAD_DIR
): Promise<string> {
  const root = resolveUploadRoot(uploadDir);
  const safeUserDir = path.join(root, path.basename(userId));
  await fs.mkdir(safeUserDir, { recursive: true });

  const safeExt = extension.replace(/[^a-zA-Z0-9.]/g, '');
  const filename = `${crypto.randomUUID()}${safeExt}`;
  const fullPath = path.join(safeUserDir, filename);

  await fs.writeFile(fullPath, buffer);
  return fullPath;
}

export async function deleteStoredFile(
  filePath: string,
  uploadDir: string = config.UPLOAD_DIR
): Promise<void> {
  if (!filePath) return;
  const root = resolveUploadRoot(uploadDir);
  const resolved = path.resolve(filePath);
  // Guard against deleting outside upload root
  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    throw new Error('Refusing to delete path outside upload directory');
  }
  try {
    await fs.unlink(resolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}
