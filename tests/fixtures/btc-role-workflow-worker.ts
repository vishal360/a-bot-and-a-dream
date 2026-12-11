import { readFileSync } from 'node:fs';
import { ResearchTrials } from '../../src/research-trials';
import { runBtcRoleWorkflow } from '../../research/workbench/src/btc-role-workflow';

/** Process-level failure injection. This worker's transport is always local. */
const [file, stop] = Bun.argv.slice(2);
const read = JSON.parse(readFileSync(file, 'utf8'));
const registry = new ResearchTrials(read.registryPath, { readonly: true });
try {
  const roles = Object.fromEntries(Object.entries(read.input.roles).map(([role, value]) => {
    const next = value as { root: string; costPlan: { bytes: string; sha256: string }; rateCard: { bytes: string; sha256: string } };
    return [role, { ...next, costPlan: { ...next.costPlan, bytes: Buffer.from(next.costPlan.bytes, 'base64') },
      rateCard: { ...next.rateCard, bytes: Buffer.from(next.rateCard.bytes, 'base64') } }];
  })) as Parameters<typeof runBtcRoleWorkflow>[0]['roles'];
  const result = await runBtcRoleWorkflow({ ...read.input, roles, source: { ...read.input.source, registry } }, {
    authorized: true, apiKey: 'fixture_workflow_never_network', clock: () => read.input.source.asOf,
    transport: async url => {
      if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 700 });
      if (stop === 'during-generation') process.exit(78);
      if (!url.endsWith(':generateContent')) throw new Error('Unexpected fixture request');
      return Response.json(read.researcherResponse);
    },
    after: stage => { if (stop === 'after-researcher' && stage === 'researcher') process.exit(77); },
  });
  console.error('Failure-injection worker unexpectedly returned', result.status);
  process.exitCode = 2;
} finally { registry.close(); }
