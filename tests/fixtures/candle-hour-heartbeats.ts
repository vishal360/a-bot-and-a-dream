/** Inbound socket pongs keep a synthetic durable stream active between candle closes. */
export function withMinuteHeartbeats<T extends { receivedMs: number }>(frames: T[], startMs: number) {
  const observations: (T | { receivedMs: number; frame: { type: 'pong' } })[] = [];
  let heartbeatMs = startMs + 60_000;
  for (const frame of frames) {
    while (heartbeatMs < frame.receivedMs) {
      observations.push({ receivedMs: heartbeatMs, frame: { type: 'pong' } });
      heartbeatMs += 60_000;
    }
    observations.push(frame);
  }
  return observations;
}
