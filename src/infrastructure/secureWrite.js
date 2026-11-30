import { renameSync, rmSync, writeFileSync } from 'node:fs';

/**
 * Writes a secret so it is never readable by others, not even briefly, and is replaced atomically.
 * @param {string} path
 * @param {string} text
 */
export function writeFileSecure(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    // An existing temp file is not ours to delete.
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') rmSync(temp, { force: true });
    throw error;
  }
}
