const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  build: string | null;
}

export function normalizeVersion(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^[vV]/, "");
}

export function parseVersion(raw: unknown): ParsedVersion | null {
  if (typeof raw !== "string") return null;
  const match = VERSION_PATTERN.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
    build: match[5] ?? null,
  };
}

function comparePrerelease(left: string | null, right: string | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const a = left.split(".");
  const b = right.split(".");
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] === undefined) return -1;
    if (b[index] === undefined) return 1;
    const numericA = /^\d+$/.test(a[index]);
    const numericB = /^\d+$/.test(b[index]);
    if (numericA && numericB) {
      const diff = Number.parseInt(a[index], 10) - Number.parseInt(b[index], 10);
      if (diff !== 0) return diff < 0 ? -1 : 1;
      continue;
    }
    if (numericA) return -1;
    if (numericB) return 1;
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a: unknown, b: unknown): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

export function isNewerVersion(latest: unknown, current: unknown): boolean {
  if (!parseVersion(latest) || !parseVersion(current)) return false;
  return compareVersions(latest, current) > 0;
}

export function getCurrentVersion(): string {
  const raw = normalizeVersion(process.env.PACKET_TOOLS_VERSION || process.env.VERSION || "");
  return raw || "0.0.0";
}
