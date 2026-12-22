/**
 * `now` with `change` applied, or `now` itself when nothing would change, so
 * a state update that changes nothing draws nothing again, as it does when
 * each part has a useState of its own.
 */
export function patched<T extends object>(now: T, change: Partial<T>): T {
  for (const key in change) if (change[key] !== now[key]) return { ...now, ...change };
  return now;
}
