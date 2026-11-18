import { StrategyRegistry } from './strategies/registry';
import { builtinStrategies } from './strategies/builtin';
import { researchStrategies } from './strategies/research';
import { runResearch, researchEngineIdentity, researchHash, validateResearchRequest } from './research-lab';
import { artifactHash } from './strategies/registry';
const registry = new StrategyRegistry();
for (const strategy of [...builtinStrategies, ...researchStrategies]) registry.register(strategy);
self.onmessage = (event: MessageEvent) => {
  try {
    self.postMessage({ type: 'progress', progress: 15, stage: 'Validating data and running frozen strategy evaluations' });
    const { request, expected } = event.data;
    const validated = validateResearchRequest(request, registry);
    if (!expected || expected.engineHash !== researchEngineIdentity().hash || expected.requestHash !== researchHash(validated) || expected.strategyHash !== artifactHash(registry.get(validated.strategyId))) throw new Error('Worker engine/input/strategy identity mismatch');
    const result = runResearch(registry, validated);
    self.postMessage({ type: 'result', result });
  } catch (error) { self.postMessage({ type: 'error', error: error instanceof Error ? error.message : 'Research evaluation failed' }); }
};
