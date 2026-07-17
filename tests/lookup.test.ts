import { describe, expect, it } from 'vitest';
import { projectFolderName, isMeaningfulSummary, sessionLabel } from '../src/path-utils.js';
import { findSession, type SessionInfo } from '../src/scanner.js';

function session(overrides: Partial<SessionInfo>): SessionInfo {
  return {
    id: 'aaaaaaaa-1111',
    dir: '',
    cwd: 'C:\\work\\my-app',
    summary: '(no summary)',
    createdAt: new Date('2026-07-15T00:00:00Z'),
    updatedAt: new Date('2026-07-15T00:00:00Z'),
    hasDb: true,
    hasPlan: true,
    hasEvents: true,
    lockFile: null,
    lockPid: null,
    ...overrides,
  };
}

describe('projectFolderName', () => {
  it('returns the last path segment', () => {
    expect(projectFolderName('C:\\Users\\me\\Downloads\\Gemini\\W-pilot')).toBe('W-pilot');
    expect(projectFolderName('/home/me/code/my-app/')).toBe('my-app');
  });
  it('handles empty input', () => {
    expect(projectFolderName('')).toBe('(unknown)');
  });
});

describe('isMeaningfulSummary / sessionLabel', () => {
  it('treats "(no summary)" and blanks as not meaningful', () => {
    expect(isMeaningfulSummary('(no summary)')).toBe(false);
    expect(isMeaningfulSummary('   ')).toBe(false);
    expect(isMeaningfulSummary('Wire up auth')).toBe(true);
  });
  it('falls back to folder name when summary is empty', () => {
    expect(sessionLabel('(no summary)', 'C:\\work\\my-app')).toBe('my-app');
    expect(sessionLabel('Real task', 'C:\\work\\my-app')).toBe('Real task');
  });
});

describe('findSession', () => {
  const sessions = [
    session({ id: 'abc123-old', cwd: 'C:\\work\\alpha', updatedAt: new Date('2026-07-10T00:00:00Z') }),
    session({ id: 'def456-new', cwd: 'C:\\work\\alpha', updatedAt: new Date('2026-07-14T00:00:00Z') }),
    session({ id: 'ghi789', cwd: 'C:\\work\\beta-service', updatedAt: new Date('2026-07-12T00:00:00Z') }),
  ];

  it('matches by id prefix', () => {
    expect(findSession(sessions, 'ghi')?.id).toBe('ghi789');
  });
  it('matches by exact folder name, newest wins', () => {
    expect(findSession(sessions, 'alpha')?.id).toBe('def456-new');
  });
  it('matches by folder-name substring (case-insensitive)', () => {
    expect(findSession(sessions, 'BETA')?.id).toBe('ghi789');
  });
  it('returns undefined when nothing matches', () => {
    expect(findSession(sessions, 'zzz')).toBeUndefined();
  });
});
