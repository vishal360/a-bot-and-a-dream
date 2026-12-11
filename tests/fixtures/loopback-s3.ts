import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

export async function withLoopbackS3(root: string, executable: string, run: (env: NodeJS.ProcessEnv) => Promise<void>) {
  const bucket = join(root, 's3-fixture');
  mkdirSync(bucket);
  const config = join(root, 'rclone.conf');
  const key = 'algory-fixture-key', secret = 'algory-fixture-secret';
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^RCLONE_|^(?:https?|all|no)_proxy$/i.test(name)));
  const env = { ...inherited, NO_PROXY: '127.0.0.1', RCLONE_CONFIG: config, PATH: dirname(executable) + delimiter + process.env.PATH };
  const server = Bun.spawn([executable, 'serve', 's3', bucket, '--addr', '127.0.0.1:0',
    '--auth-key', `${key},${secret}`, '--config', config], { env, stdout: 'ignore', stderr: 'pipe' });
  try {
    const log = server.stderr.getReader(), decoder = new TextDecoder();
    const timeout = new Promise<never>((_, reject) => {
      AbortSignal.timeout(8000).addEventListener('abort', () => reject(new Error('S3 fixture did not listen')), { once: true });
    });
    let tail = '', endpoint = '';
    while (!endpoint) {
      const chunk = await Promise.race([log.read(), timeout]);
      if (chunk.done) throw new Error('S3 fixture exited before listening');
      tail = (tail + decoder.decode(chunk.value, { stream: true })).slice(-4096);
      endpoint = tail.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? '';
    }
    writeFileSync(config, ['[s3fixture]', 'type = s3', 'provider = Rclone', `endpoint = ${endpoint}`,
      `access_key_id = ${key}`, `secret_access_key = ${secret}`, 'use_multipart_uploads = false', ''].join('\n'), { flag: 'wx' });
    await run(env);
  } finally {
    server.kill();
    await server.exited;
  }
}
