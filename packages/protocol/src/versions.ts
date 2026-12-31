/**
 * Versions as OwnBase's releases name them (`v0.2.0-alpha.186`), ordered as
 * semantic versioning orders them. The desktop app takes an update by these
 * rules, and a server tells its owner about a newer release by them too.
 */

/** `1.2.3-beta.4` as its parts, or null when it is not a version. */
function parseVersion(text: string): { core: number[]; pre: (number | string)[] } | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4]
      ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
      : [],
  };
}

/**
 * Orders two versions as semantic versioning does: 1.0.0-beta.2 before
 * 1.0.0-beta.10, and both before 1.0.0. Null when either is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p - q;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * Whether a copy running `current` may take `version`: only a newer one, and
 * a pre-release only for a copy that is itself one.
 */
export function isOffered(version: string, current: string): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  if (parsed.pre.length > 0 && (parseVersion(current)?.pre.length ?? 0) === 0) return false;
  return (compareVersions(version, current) ?? 0) > 0;
}
