export function compactCoolingDown(previous: unknown, usedBytes: number, now = Date.now()) {
  if (!previous || typeof previous !== 'object' || !('at' in previous) || !('usedBytes' in previous)) return false;
  const { at, usedBytes: priorBytes } = previous;
  return (
    typeof at === 'number' &&
    Number.isFinite(at) &&
    typeof priorBytes === 'number' &&
    Number.isFinite(priorBytes) &&
    priorBytes >= 0 &&
    at <= now &&
    now - at < 7 * 86400000 &&
    usedBytes > priorBytes * 0.8
  );
}
