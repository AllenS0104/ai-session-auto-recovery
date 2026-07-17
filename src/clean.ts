import { homedir } from 'os';
import { join } from 'path';
import { readdir, stat, unlink } from 'fs/promises';

export interface CleanCandidate {
  path: string;
  ageDays: number;
  mtime: Date;
}

export interface CleanResult {
  recoveryDir: string;
  olderThanDays: number;
  dryRun: boolean;
  removed: CleanCandidate[];
  kept: number;
}

function recoveryDir(): string {
  return join(homedir(), '.asrp', 'recoveries');
}

/**
 * Parse an "--older-than" value like "30d", "12h", or a bare number (days).
 * Returns the threshold in days, or null when the input cannot be parsed
 * (so callers can warn instead of silently deleting with a wrong threshold).
 */
export function parseOlderThanDays(input: string | undefined): number | null {
  if (input === undefined || input === null || String(input).trim() === '') return null;
  const match = String(input).trim().match(/^(\d+(?:\.\d+)?)\s*([dhw]?)$/i);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === 'h') return value / 24;
  if (unit === 'w') return value * 7;
  return value; // days (default)
}

/**
 * Prune ASRP recovery artifacts older than the threshold. The recovery index
 * (index.json) is always preserved. When dryRun is true nothing is deleted.
 */
export async function cleanRecoveries(options: {
  olderThanDays: number;
  dryRun?: boolean;
  now?: Date;
}): Promise<CleanResult> {
  const dir = recoveryDir();
  const now = options.now ?? new Date();
  const removed: CleanCandidate[] = [];
  let kept = 0;

  let files: string[] = [];
  try {
    files = await readdir(dir);
  } catch {
    return { recoveryDir: dir, olderThanDays: options.olderThanDays, dryRun: !!options.dryRun, removed, kept };
  }

  for (const file of files) {
    if (file === 'index.json') {
      kept++;
      continue;
    }
    if (!/\.(md|json)$/i.test(file)) {
      kept++;
      continue;
    }

    const full = join(dir, file);
    const st = await stat(full).catch(() => null);
    if (!st?.isFile()) {
      kept++;
      continue;
    }

    const ageDays = (now.getTime() - st.mtime.getTime()) / 86_400_000;
    if (ageDays >= options.olderThanDays) {
      if (!options.dryRun) {
        await unlink(full).catch(() => undefined);
      }
      removed.push({ path: full, ageDays, mtime: st.mtime });
    } else {
      kept++;
    }
  }

  return {
    recoveryDir: dir,
    olderThanDays: options.olderThanDays,
    dryRun: !!options.dryRun,
    removed,
    kept,
  };
}
