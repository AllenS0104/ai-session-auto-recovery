import { basename, normalize, resolve } from 'path';
import { homedir } from 'os';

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

/** Replace the user's home directory prefix with `~` for compact display. */
export function tildifyPath(pathValue: string): string {
  if (!pathValue) return '(unknown)';
  const home = homedir().replace(/[\\/]+$/, '');
  if (!home) return pathValue;

  const isPrefix = process.platform === 'win32'
    ? pathValue.toLowerCase().startsWith(home.toLowerCase())
    : pathValue.startsWith(home);
  if (!isPrefix) return pathValue;

  const rest = pathValue.slice(home.length);
  if (rest === '') return '~';
  if (!/^[\\/]/.test(rest)) return pathValue;
  return '~' + rest;
}

/** Shorten a path for one-line display, keeping the head and tail around an ellipsis. */
export function shortenPath(pathValue: string, maxLength = 60): string {
  const p = tildifyPath(pathValue);
  if (p.length <= maxLength) return p;

  const sep = p.includes('\\') ? '\\' : '/';
  const parts = p.split(/[\\/]/).filter(Boolean);
  const tail: string[] = [];

  // Keep as many trailing segments as fit alongside the head + ellipsis.
  for (let i = parts.length - 1; i >= 0; i--) {
    const candidate = [parts[i], ...tail];
    const rendered = `${parts[0]}${sep}...${sep}${candidate.join(sep)}`;
    if (rendered.length > maxLength && tail.length > 0) break;
    tail.unshift(parts[i]);
    if (i === 0) break;
  }

  const rendered = `${parts[0]}${sep}...${sep}${tail.join(sep)}`;
  if (rendered.length <= maxLength) return rendered;
  return '...' + p.slice(-(maxLength - 3));
}

/** Best human-friendly label for a session: real summary if present, else the project folder name. */
export function sessionLabel(summary: string | undefined | null, cwd: string): string {
  return isMeaningfulSummary(summary) ? summary!.trim() : projectFolderName(cwd);
}
