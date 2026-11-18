import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

function comparable(path: string): string {
  // Native Windows realpath can return an extended DOS/UNC prefix. Case and
  // that prefix are spelling differences, not permission to follow an alias.
  if (process.platform === 'win32') {
    path = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
    return resolve(path).toLowerCase();
  }
  return resolve(path);
}

/** Refuse symlinks and redirected paths, including Bun/Windows junctions.
 * Not a handle-based TOCTOU defense: callers must control concurrent writers.
 * Non-redirecting Windows reparse tags are not identified by Node's fs API.
 */
export function assertSafePath(path: string, root?: string): string {
  const full = resolve(path);
  if (root) {
    const rel = relative(resolve(root), full);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('path escapes configured root');
  }
  let cursor = full;
  for (;;) {
    const parent = dirname(cursor);
    let missing = false;
    try {
      if (lstatSync(cursor).isSymbolicLink()) throw new Error(`symlink/reparse path refused: ${cursor}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      missing = true;
    }
    if (missing) {
      // Bun's Windows lstat follows junctions, including dangling ones (ENOENT).
      // An entry that exists but cannot be statted is not a safe new destination.
      if (parent !== cursor) {
        try {
          if (readdirSync(parent).some(name => comparable(resolve(parent, name)) === comparable(cursor)))
            throw new Error(`symlink/reparse or unreadable path refused: ${cursor}`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    } else {
      // realpathSync (non-native) also fails to resolve Bun Windows junctions.
      // Native canonicalization failure is fatal, not evidence of absence.
      if (comparable(realpathSync.native(cursor)) !== comparable(cursor))
        throw new Error(`symlink/reparse or aliased path refused: ${cursor}`);
    }
    if (parent === cursor) break;
    cursor = parent;
  }
  return full;
}
