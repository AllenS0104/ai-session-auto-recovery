import { describe, it, expect } from 'vitest';
import {
  buildAsrpPackage,
  validateAsrpPackage,
  checkCompatibility,
  compareVersions,
  FORMAT_VERSION,
  MIN_COMPATIBLE_VERSION,
} from '../src/protocol.js';
import type { RecoveryContext } from '../src/recovery/context-builder.js';

function sampleContext(): RecoveryContext {
  return {
    session: {
      id: 'abc123def456',
      cwd: 'C:\\proj\\demo',
      summary: 'Demo session',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      updatedAt: new Date('2026-01-02T11:00:00Z'),
      status: 'interrupted',
      statusReason: 'lock present, process dead',
    },
    plan: '# Plan\n- do the thing',
    todos: { todos: [], stats: { total: 0, done: 0, pending: 0, inProgress: 0 } } as any,
    events: null,
    recoveryHint: 'Continue the demo work.',
  };
}

describe('buildAsrpPackage', () => {
  it('produces a versioned, valid package with ISO timestamps', () => {
    const pkg = buildAsrpPackage(sampleContext());
    expect(pkg.format_version).toBe(FORMAT_VERSION);
    expect(pkg.min_compatible_version).toBe(MIN_COMPATIBLE_VERSION);
    expect(pkg.kind).toBe('asrp.recovery-package');
    expect(pkg.source_tool).toBe('copilot-cli');
    expect(pkg.session.createdAt).toBe('2026-01-01T10:00:00.000Z');
    expect(typeof pkg.exported_at).toBe('string');
    expect(validateAsrpPackage(pkg).valid).toBe(true);
  });

  it('honours a custom source tool', () => {
    const pkg = buildAsrpPackage(sampleContext(), { sourceTool: 'cursor' });
    expect(pkg.source_tool).toBe('cursor');
  });
});

describe('validateAsrpPackage', () => {
  it('rejects a non-object', () => {
    expect(validateAsrpPackage(null).valid).toBe(false);
    expect(validateAsrpPackage('x').valid).toBe(false);
  });

  it('reports missing required fields', () => {
    const res = validateAsrpPackage({ kind: 'asrp.recovery-package' });
    expect(res.valid).toBe(false);
    expect(res.errors.some(e => e.includes('format_version'))).toBe(true);
    expect(res.errors.some(e => e.includes('session'))).toBe(true);
  });

  it('rejects a wrong kind', () => {
    const pkg = buildAsrpPackage(sampleContext()) as any;
    pkg.kind = 'something-else';
    expect(validateAsrpPackage(pkg).valid).toBe(false);
  });
});

describe('version compatibility', () => {
  it('compares semver correctly', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.2.0', '1.1.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '2.0.0')).toBeLessThan(0);
  });

  it('treats the current version as exact', () => {
    expect(checkCompatibility({ format_version: FORMAT_VERSION }).level).toBe('exact');
  });

  it('reads older same-major packages as compatible', () => {
    expect(checkCompatibility({ format_version: '1.0.0' }).level).not.toBe('unsupported');
  });

  it('rejects a newer major package', () => {
    const res = checkCompatibility({ format_version: '2.0.0' });
    expect(res.level).toBe('unsupported');
  });
});
