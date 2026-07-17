import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, utimes, readdir, mkdir } from 'fs/promises';
import { tmpdir, homedir } from 'os';
import { join } from 'path';
import { parseOlderThanDays, cleanRecoveries } from '../src/clean.js';

describe('parseOlderThanDays', () => {
  it('parses day/hour/week suffixes', () => {
    expect(parseOlderThanDays('30d')).toBe(30);
    expect(parseOlderThanDays('12h')).toBeCloseTo(0.5, 5);
    expect(parseOlderThanDays('2w')).toBe(14);
    expect(parseOlderThanDays('7')).toBe(7);
  });

  it('falls back on invalid input', () => {
    expect(parseOlderThanDays(undefined)).toBeNull();
    expect(parseOlderThanDays('')).toBeNull();
    expect(parseOlderThanDays('garbage')).toBeNull();
    expect(parseOlderThanDays('5x')).toBeNull();
    expect(parseOlderThanDays('0')).toBe(0);
  });
});

describe('cleanRecoveries', () => {
  it('removes old artifacts, keeps fresh ones and index.json', async () => {
    // cleanRecoveries targets ~/.asrp/recoveries; seed real files there but tag
    // them so we only assert on our own fixtures.
    const dir = join(homedir(), '.asrp', 'recoveries');
    await mkdir(dir, { recursive: true });

    const tag = `test-${process.pid}-${Date.now()}`;
    const oldFile = join(dir, `${tag}-old.json`);
    const freshFile = join(dir, `${tag}-fresh.json`);
    await writeFile(oldFile, '{}', 'utf-8');
    await writeFile(freshFile, '{}', 'utf-8');

    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);
    await utimes(oldFile, old, old);

    const result = await cleanRecoveries({ olderThanDays: 30, dryRun: true, now });
    const removedPaths = result.removed.map(r => r.path);
    expect(removedPaths).toContain(oldFile);
    expect(removedPaths).not.toContain(freshFile);

    // cleanup our fixtures regardless of dry-run
    const { unlink } = await import('fs/promises');
    await unlink(oldFile).catch(() => {});
    await unlink(freshFile).catch(() => {});
  });

  it('never lists index.json for removal', async () => {
    const result = await cleanRecoveries({ olderThanDays: 0, dryRun: true });
    expect(result.removed.some(r => r.path.endsWith('index.json'))).toBe(false);
  });
});
