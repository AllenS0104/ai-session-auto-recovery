import { basename, normalize, resolve } from 'path';

export function normalizeFsPath(pathValue: string): string {
  if (!pathValue) return '';

  const normalized = normalize(resolve(pathValue)).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isSamePath(a: string, b: string): boolean {
  return normalizeFsPath(a) === normalizeFsPath(b);
}

/** The last path segment of a cwd, e.g. C:\...\my-app → "my-app". */
export function projectFolderName(cwd: string): string {
  if (!cwd) return '(unknown)';
  return basename(cwd.replace(/[\\/]+$/, '')) || cwd;
}

/** True if a session summary is a real, human-readable label (not empty / "(no summary)"). */
export function isMeaningfulSummary(summary: string | undefined | null): boolean {
  const s = (summary || '').trim();
  return s.length > 0 && s !== '(no summary)';
}

/** Best human-friendly label for a session: real summary if present, else the project folder name. */
export function sessionLabel(summary: string | undefined | null, cwd: string): string {
  return isMeaningfulSummary(summary) ? summary!.trim() : projectFolderName(cwd);
}
