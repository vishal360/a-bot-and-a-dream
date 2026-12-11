import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafePath } from '../src/path-safety';
import { assessAccountFunding, collectAccountFunding, readAccountFunding } from './lighter-account-funding';

const usage = `Usage:
  bun scripts/btc-account-funding.ts collect NAME ACCOUNT_INDEX FROM_EPOCH_S TO_EPOCH_S --authorize-account-read
  bun scripts/btc-account-funding.ts verify DIRECTORY MANIFEST_SHA256
  bun scripts/btc-account-funding.ts assess FIRST_DIR FIRST_SHA256 SECOND_DIR SECOND_SHA256 PUBLIC_DIR PUBLIC_SHA256

Collect only with an operator-issued read-only token in ALGORY_LIGHTER_FUNDING_READ_TOKEN.
Outputs go to a new data/lighter-account-funding/NAME directory. FROM and TO are inclusive completed UTC hours.
Verify and assess operate offline. They preserve evidence for review and cannot qualify settlement or authorize orders.`;

function summary(result: ReturnType<typeof readAccountFunding>) {
  const { request, startedAt, observedAt, accountRows, pages, accountSettlementVerified, ordersAuthorized } = result.manifest;
  return { manifestSha256: result.manifestSha256, from: request.from, to: request.to,
    startedAt, observedAt, accountRows, pages: pages.length, accountSettlementVerified, ordersAuthorized };
}

if (import.meta.main) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const [first, second, third, fourth, fifth, sixth] = args;
    let output: unknown;
    if (command === '--help' && args.length === 0) {
      console.log(usage);
    } else if (command === 'collect' && args.length === 5 && fifth === '--authorize-account-read' &&
        /^[a-z0-9][a-z0-9-]{0,63}$/.test(first) && [second, third, fourth].every(value => /^(0|[1-9]\d{0,15})$/.test(value))) {
      const base = assertSafePath(fileURLToPath(new URL('../data/lighter-account-funding', import.meta.url)));
      const directory = assertSafePath(join(base, first), base);
      mkdirSync(base, { recursive: true, mode: 0o700 });
      const result = await collectAccountFunding(directory, { accountIndex: Number(second), from: Number(third), to: Number(fourth) },
        { authorizeAccountRead: true, token: process.env.ALGORY_LIGHTER_FUNDING_READ_TOKEN });
      output = { directory: `data/lighter-account-funding/${first}`, ...summary(result) };
    } else if (command === 'verify' && args.length === 2) {
      output = summary(readAccountFunding({ directory: first, sha256: second }));
    } else if (command === 'assess' && args.length === 6) {
      output = assessAccountFunding({ directory: first, sha256: second }, { directory: third, sha256: fourth },
        { directory: fifth, sha256: sixth });
    } else {
      throw new Error('Invalid account funding command. Use --help for the accepted arguments.');
    }
    if (output) console.log(JSON.stringify(output, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Account funding command failed');
    process.exitCode = 1;
  }
}
