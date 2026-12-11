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

function linkStatIfPresent(path: string) {
  try { return lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

function parentListsPath(parent: string, path: string): boolean {
  try { return readdirSync(parent).some(name => comparable(resolve(parent, name)) === comparable(path)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return false;
  }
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
    let stat = linkStatIfPresent(cursor);
    if (!stat && parent !== cursor && parentListsPath(parent, cursor)) {
      // A concurrent creator may have published the entry since the first lookup.
      // A listed entry that is still missing to lstat may be a dangling junction.
      stat = linkStatIfPresent(cursor);
      if (!stat) throw new Error(`symlink/reparse or unreadable path refused: ${cursor}`);
    }
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error(`symlink/reparse path refused: ${cursor}`);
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
