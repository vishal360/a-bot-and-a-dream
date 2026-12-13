import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Keep scratch paths compatible with the production alias guards. Windows Bun
// children without an explicit env may still inherit the original short TEMP.
const resolved = realpathSync.native(tmpdir());
if (process.platform === 'win32' && /~\d/.test(resolved)) throw new Error(`TEMP still contains an 8.3 short name: ${resolved}`);
process.env.TEMP = process.env.TMP = process.env.TMPDIR = resolved;
