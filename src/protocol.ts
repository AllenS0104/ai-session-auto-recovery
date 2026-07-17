import type { RecoveryContext } from './recovery/context-builder.js';

/**
 * ASRP standard package format.
 *
 * This is the interoperable, tool-agnostic envelope described in
 * DISCUSSION-ROUND2 §6 ("版本兼容与升级策略"). A package wraps a captured
 * RecoveryContext together with versioning + provenance metadata so it can be
 * shared, archived, or re-imported by any ASRP-compatible tool.
 */
export const FORMAT_VERSION = '1.0.0';
export const MIN_COMPATIBLE_VERSION = '1.0.0';

export interface AsrpPackage {
  format_version: string;
  min_compatible_version: string;
  kind: 'asrp.recovery-package';
  /** Which adapter produced the source session (Copilot CLI today). */
  source_tool: string;
  /** When this package was exported (ISO-8601). */
  exported_at: string;
  session: RecoveryContext['session'] & { createdAt: string; updatedAt: string };
  plan: RecoveryContext['plan'];
  todos: RecoveryContext['todos'];
  events: RecoveryContext['events'];
  recovery_hint: string;
}

/** Build an ASRP standard package from a recovery context. */
export function buildAsrpPackage(
  context: RecoveryContext,
  options: { sourceTool?: string } = {}
): AsrpPackage {
  return {
    format_version: FORMAT_VERSION,
    min_compatible_version: MIN_COMPATIBLE_VERSION,
    kind: 'asrp.recovery-package',
    source_tool: options.sourceTool ?? 'copilot-cli',
    exported_at: new Date().toISOString(),
    session: {
      ...context.session,
      createdAt: toIso(context.session.createdAt),
      updatedAt: toIso(context.session.updatedAt),
    },
    plan: context.plan,
    todos: context.todos,
    events: context.events,
    recovery_hint: context.recoveryHint,
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Parse "1.2.3" into a comparable tuple. Missing/invalid parts become 0. */
function parseSemver(version: string): [number, number, number] {
  const parts = String(version)
    .split('.')
    .map(p => Number.parseInt(p, 10));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/** Returns <0, 0, >0 like a comparator for two semver strings. */
export function compareVersions(a: string, b: string): number {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i] - vb[i];
  }
  return 0;
}

export type Compatibility =
  | { level: 'exact' }
  | { level: 'compatible' }
  | { level: 'unsupported'; reason: string };

/**
 * Decide whether a package produced by another version can be read by this
 * runtime, per the strategy ratified in DISCUSSION-ROUND2 §6.1.
 */
export function checkCompatibility(pkg: Pick<AsrpPackage, 'format_version'>): Compatibility {
  const pkgVersion = pkg.format_version;
  if (compareVersions(pkgVersion, FORMAT_VERSION) === 0) {
    return { level: 'exact' };
  }
  // Best-effort read as long as our runtime is >= the package's floor and the
  // package is not newer than what we understand at a breaking (major) level.
  if (compareVersions(FORMAT_VERSION, MIN_COMPATIBLE_VERSION) >= 0) {
    const pkgMajor = parseSemver(pkgVersion)[0];
    const ourMajor = parseSemver(FORMAT_VERSION)[0];
    if (pkgMajor <= ourMajor) {
      return { level: 'compatible' };
    }
    return {
      level: 'unsupported',
      reason: `package format ${pkgVersion} is newer than supported ${FORMAT_VERSION}`,
    };
  }
  return {
    level: 'unsupported',
    reason: `package format ${pkgVersion} predates minimum ${MIN_COMPATIBLE_VERSION}`,
  };
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Lightweight structural validator that mirrors schema/asrp-package.schema.json.
 * Kept dependency-free so the CLI stays zero-network / zero-runtime-deps for
 * this path.
 */
export function validateAsrpPackage(value: unknown): ValidationResult {
  const errors: string[] = [];
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  if (!isObject(value)) {
    return { valid: false, errors: ['package must be a JSON object'] };
  }

  const requireString = (key: string) => {
    if (typeof value[key] !== 'string' || (value[key] as string).length === 0) {
      errors.push(`missing or empty string field: ${key}`);
    }
  };

  requireString('format_version');
  requireString('min_compatible_version');
  requireString('source_tool');
  requireString('exported_at');
  requireString('recovery_hint');

  if (value.kind !== 'asrp.recovery-package') {
    errors.push(`kind must be "asrp.recovery-package" (got ${JSON.stringify(value.kind)})`);
  }

  if (!isObject(value.session)) {
    errors.push('missing object field: session');
  } else {
    const session = value.session as Record<string, unknown>;
    if (typeof session.id !== 'string' || session.id.length === 0) {
      errors.push('session.id must be a non-empty string');
    }
    if (typeof session.cwd !== 'string') {
      errors.push('session.cwd must be a string');
    }
  }

  // plan may be string | null; todos/events may be object | null.
  if (!(value.plan === null || typeof value.plan === 'string')) {
    errors.push('plan must be a string or null');
  }
  if (!(value.todos === null || isObject(value.todos))) {
    errors.push('todos must be an object or null');
  }
  if (!(value.events === null || isObject(value.events))) {
    errors.push('events must be an object or null');
  }

  return { valid: errors.length === 0, errors };
}
