import { acceptanceCriteria } from '../src/lighter-acceptance';

type Observer = {
  now: () => number;
  sample: () => number; // The monotonic timestamp actually recorded by acceptance.sample().
  sleep: (milliseconds: number) => Promise<void>;
  progress: (startedMono: number) => Promise<void>;
};

/** Heartbeat I/O runs alongside sampling. Drain it before publishing a verdict. */
export async function observeAcceptance(durationMs: number, observer: Observer) {
  if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > acceptanceCriteria.sustainedMs) throw new Error('Invalid observation duration');
  const start = observer.sample();
  let latest = start, lastProgress = start;
  let pending: Promise<void> | undefined;
  let failure: { error: unknown } | undefined;
  const update = () => {
    lastProgress = observer.now();
    pending = (async () => observer.progress(start))()
      .catch(error => { failure = { error }; })
      .finally(() => { pending = undefined; });
  };
  update();
  try {
    while (latest - start < durationMs) {
      await observer.sleep(Math.min(1000, Math.max(1, durationMs - (observer.now() - start))));
      if (failure) throw failure.error;
      latest = observer.sample();
      if (latest - start < durationMs && !pending && observer.now() - lastProgress >= 60000) update();
    }
  } finally {
    await pending;
  }
  if (failure) throw failure.error;
}
