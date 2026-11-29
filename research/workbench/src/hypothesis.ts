/** Bounded synthetic hypotheses: the ONLY external input to a workbench graph run.
 *  Named catalog entries plus a seed, a bar count and opaque immutable reference IDs/digests.
 *  References are never dereferenced (no file reads); holdout/prospective references are refused. */
const HEX64 = /^[a-f0-9]{64}$/;

export const HYPOTHESIS_VERSION = 'algory-workbench-hypothesis-v1';
export type SyntheticRule = 'trend' | 'reversion';
export type SyntheticGenerator = { startUnits: number; driftUnits: number; volatilityUnits: number; reversionPermille: number };
type CatalogEntry = { statement: string; rule: SyntheticRule; generator: SyntheticGenerator };
export const HYPOTHESIS_CATALOG: Readonly<Record<string, CatalogEntry>> = Object.freeze({
  'synthetic-drift-demo': Object.freeze({
    statement: 'Synthetic fixture: a seeded integer random walk with a small drift exercises the researcher, backtest worker and reviewer path.',
    rule: 'trend' as const, generator: Object.freeze({ startUnits: 1_000_000, driftUnits: 20, volatilityUnits: 800, reversionPermille: 0 }),
  }),
  'synthetic-reversion-demo': Object.freeze({
    statement: 'Synthetic fixture: a seeded integer series pulled back toward its start exercises the same pipeline with a reversion stub rule.',
    rule: 'reversion' as const, generator: Object.freeze({ startUnits: 1_000_000, driftUnits: 0, volatilityUnits: 600, reversionPermille: 50 }),
  }),
});
export type SyntheticReference = { id: string; sha256: string };
export type SyntheticHypothesis = {
  version: typeof HYPOTHESIS_VERSION; name: string; statement: string; synthetic: true;
  seed: number; bars: number; rule: SyntheticRule; generator: SyntheticGenerator; references: SyntheticReference[];
};
export const HYPOTHESIS_LIMITS = Object.freeze({ minBars: 100, maxBars: 5000, maxSeed: 2 ** 31 - 1, maxReferences: 10 });
const REFERENCE_ID = /^[a-z0-9][a-z0-9:._-]{0,79}$/;

/** Build from a catalog name and bounded parameters. */
export function buildHypothesis(input: { name: string; seed?: number; bars?: number; references?: SyntheticReference[] }): SyntheticHypothesis {
  const entry = Object.hasOwn(HYPOTHESIS_CATALOG, input.name) ? HYPOTHESIS_CATALOG[input.name] : null;
  if (!entry) throw new Error(`Unknown synthetic hypothesis ${JSON.stringify(String(input.name).slice(0, 60))}; choose one of ${Object.keys(HYPOTHESIS_CATALOG).join(', ')}`);
  return validateHypothesis({ version: HYPOTHESIS_VERSION, name: input.name, statement: entry.statement, synthetic: true,
    seed: input.seed ?? 1, bars: input.bars ?? 500, rule: entry.rule, generator: { ...entry.generator }, references: input.references ?? [] });
}

const sameGenerator = (a: any, b: SyntheticGenerator) => !!a && typeof a === 'object' && !Array.isArray(a) &&
  Object.keys(a).length === Object.keys(b).length && (Object.keys(b) as (keyof SyntheticGenerator)[]).every(k => a[k] === b[k]);
/** Strict validation; the result is a fresh frozen copy that must equal the catalog entry. */
export function validateHypothesis(raw: unknown): SyntheticHypothesis {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Hypothesis must be an object');
  const h = raw as Record<string, any>;
  const keys = ['version', 'name', 'statement', 'synthetic', 'seed', 'bars', 'rule', 'generator', 'references'];
  if (Object.keys(h).length !== keys.length || keys.some(k => !Object.hasOwn(h, k))) throw new Error('Hypothesis fields must be exactly the v1 fields');
  if (h.version !== HYPOTHESIS_VERSION || h.synthetic !== true) throw new Error('Only synthetic v1 hypotheses are accepted');
  const entry = typeof h.name === 'string' && Object.hasOwn(HYPOTHESIS_CATALOG, h.name) ? HYPOTHESIS_CATALOG[h.name] : null;
  if (!entry) throw new Error('Hypothesis name is not in the synthetic catalog');
  if (h.statement !== entry.statement || h.rule !== entry.rule || !sameGenerator(h.generator, entry.generator))
    throw new Error('Hypothesis statement, rule and generator must equal the catalog entry');
  if (!Number.isSafeInteger(h.seed) || h.seed < 0 || h.seed > HYPOTHESIS_LIMITS.maxSeed) throw new Error(`Seed must be an integer 0..${HYPOTHESIS_LIMITS.maxSeed}`);
  if (!Number.isSafeInteger(h.bars) || h.bars < HYPOTHESIS_LIMITS.minBars || h.bars > HYPOTHESIS_LIMITS.maxBars) throw new Error(`Bars must be an integer ${HYPOTHESIS_LIMITS.minBars}..${HYPOTHESIS_LIMITS.maxBars}`);
  if (!Array.isArray(h.references) || h.references.length > HYPOTHESIS_LIMITS.maxReferences) throw new Error(`At most ${HYPOTHESIS_LIMITS.maxReferences} references`);
  const seen = new Set<string>();
  const references = h.references.map((r: any) => {
    if (!r || typeof r !== 'object' || Object.keys(r).length !== 2 || typeof r.id !== 'string' || !REFERENCE_ID.test(r.id) || typeof r.sha256 !== 'string' || !HEX64.test(r.sha256))
      throw new Error('Each reference must be {id, sha256} with a bounded lowercase id and a sha256 hex digest');
    if (/^(?:holdout|prospective)/.test(r.id)) throw new Error('Holdout and prospective references are not allowed in the workbench');
    if (seen.has(r.id)) throw new Error('Duplicate reference id');
    seen.add(r.id);
    return { id: r.id, sha256: r.sha256 };
  });
  return Object.freeze({ version: HYPOTHESIS_VERSION, name: h.name, statement: entry.statement, synthetic: true as const, seed: h.seed, bars: h.bars,
    rule: entry.rule, generator: { ...entry.generator }, references }) as SyntheticHypothesis;
}

/** Parse a CLI `--ref id=sha256` value. */
export function parseReference(text: string): SyntheticReference {
  const i = typeof text === 'string' ? text.indexOf('=') : -1;
  if (i < 1 || text.length > 160) throw new Error('--ref must be id=sha256');
  return { id: text.slice(0, i), sha256: text.slice(i + 1) };
}
