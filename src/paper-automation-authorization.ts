import type { Store } from './store';

type Scope = 'fleet' | 'agent';
const paperAutomationToken = (store: Store, scope: Scope) => store.get(`${scope}PaperAuthorization`) ?? null;

export function setPaperAutomationEnabled(store: Store, scope: Scope, enabled: boolean) {
  store.db.transaction(() => {
    if (store.get(`${scope}Enabled`) === enabled && paperAutomationToken(store, scope) !== null) return;
    store.set(`${scope}Enabled`, enabled);
    store.set(`${scope}PaperAuthorization`, crypto.randomUUID());
  }).immediate();
}

export function capturePaperOpeningAuthorization(store: Store, scope: Scope | null) {
  const audit = store.db.query<{ id: number }, []>('SELECT id FROM audit ORDER BY id DESC LIMIT 1').get();
  return { scope, scopeEnabled: scope ? !!store.get(`${scope}Enabled`) : true, token: scope ? paperAutomationToken(store, scope) : null,
    paperEnabled: store.get('paperSession')?.enabled === true, activation: store.get('paperActivationToken'),
    halted: !!store.get('halted'), auditId: audit?.id ?? 0 };
}

export function assertPaperOpeningCurrent(store: Store, auth: ReturnType<typeof capturePaperOpeningAuthorization>) {
  const { scope, scopeEnabled, token, paperEnabled, activation, halted, auditId } = auth;
  if (scope) {
    const name = scope === 'fleet' ? 'Bot automation' : 'Agent automation';
    if (!scopeEnabled || !store.get(`${scope}Enabled`)) throw new Error(`${name} is not enabled; exposure increases rejected`);
    if (paperAutomationToken(store, scope) !== token) throw new Error(`${name} authorization changed during the order`);
  }
  if (!paperEnabled || halted) throw new Error('Paper activation required or risk halt latched at submission');
  if (store.get('paperActivationToken') !== activation) throw new Error('Paper session authorization changed during the order');
  if (store.db.query("SELECT id FROM audit WHERE id>? AND action='EMERGENCY_HALT' LIMIT 1").get(auditId)) {
    throw new Error('Emergency halt interrupted the order');
  }
}
