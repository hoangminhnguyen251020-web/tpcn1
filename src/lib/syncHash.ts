/**
 * Deterministic lightweight hashing utilities shared by client and server
 * for bandwidth-optimized delta synchronization (only changed rows are transmitted).
 */

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec)
      .filter((k) => k !== 'createdAt' && k !== 'updatedAt' && k !== 'rowHash')
      .sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`)
      .join(',')}}`;
  }
  return '';
}

function fnv1a32(str: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function computeRecordHash(record: Record<string, unknown>): string {
  const canonical = stableStringify(record);
  const h1 = fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = fnv1a32(`${canonical.length}:${canonical}`, 0x9e3779b9)
    .toString(16)
    .padStart(8, '0');
  return `${h1}${h2}`;
}

export function computeCollectionFingerprint(
  entries: ReadonlyArray<{ id: string; rowHash: string }>
): string {
  if (entries.length === 0) return '0:0000000000000000';
  let acc1 = 0;
  let acc2 = 0;
  for (const entry of entries) {
    const pair = `${entry.id}:${entry.rowHash}`;
    acc1 = (acc1 ^ fnv1a32(pair, 0x811c9dc5)) >>> 0;
    acc2 = (acc2 + fnv1a32(pair, 0x9e3779b9)) >>> 0;
  }
  return `${entries.length}:${acc1.toString(16).padStart(8, '0')}${acc2.toString(16).padStart(8, '0')}`;
}

export function timestampValueToMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'object') {
    const rec = val as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') return rec.toMillis();
    if (typeof rec.seconds === 'number') return rec.seconds * 1000;
  }
  return 0;
}
