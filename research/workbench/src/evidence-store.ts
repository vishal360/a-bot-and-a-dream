/** Concrete read-only adapter from an Agent Workbench workspace to the evidence reader seam
 *  (docs/AGENT_WORKBENCH_EVIDENCE.md). It opens the workspace with the same validation and
 *  read-only mode the dashboard view uses, and exposes only Workspace.artifact: no paths, SQL,
 *  runs, registry, leases or checkpoints reach the reader or any agent. */
import { Workspace } from './workspace';
import { evidenceTools, type ArtifactSource } from './evidence-reader';

export function openArtifactSource(dir: string): { source: ArtifactSource; close: () => void } {
  const ws = Workspace.open(dir, { readonly: true });
  let open = true;
  const source: ArtifactSource = Object.freeze({
    artifact: (runId: string, kind: Parameters<ArtifactSource['artifact']>[1]) => {
      if (!open) throw new Error('Workbench evidence source is closed');
      return ws.artifact(runId, kind);
    },
  });
  return { source, close: () => { if (open) { open = false; ws.close(); } } };
}

/** Open, bind one scope, run a SYNCHRONOUS callback, and always close (Windows keeps file
 *  handles otherwise). A promise-returning callback is refused because the store would close first. */
export function withRunEvidence<T>(dir: string, request: unknown, fn: (tools: ReturnType<typeof evidenceTools>) => T): T {
  const { source, close } = openArtifactSource(dir);
  try {
    const out = fn(evidenceTools(source, request));
    if (out && typeof (out as any).then === 'function') throw new Error('withRunEvidence callbacks must be synchronous');
    return out;
  } finally { close(); }
}
