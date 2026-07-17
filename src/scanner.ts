import { readdir, stat } from 'fs/promises';
import { join } from 'path';
import { homedir } from 'os';
import { parseWorkspace } from './parsers/workspace.js';
import { projectFolderName } from './path-utils.js';

export interface SessionInfo {
  id: string;
  dir: string;
  cwd: string;
  summary: string;
  createdAt: Date;
  updatedAt: Date;
  hasDb: boolean;
  hasPlan: boolean;
  hasEvents: boolean;
  lockFile: string | null;
  lockPid: number | null;
}

export async function scanSessions(): Promise<SessionInfo[]> {
  const sessionRoot = join(homedir(), '.copilot', 'session-state');

  let entries: string[];
  try {
    entries = await readdir(sessionRoot);
  } catch {
    return [];
  }

  const sessions: SessionInfo[] = [];

  for (const entry of entries) {
    const sessionDir = join(sessionRoot, entry);
    const st = await stat(sessionDir).catch(() => null);
    if (!st?.isDirectory()) continue;

    try {
      const files = await readdir(sessionDir);

      // Parse workspace.yaml
      const workspace = await parseWorkspace(sessionDir);
      if (!workspace) continue;

      // Find lock file
      const lockFile = files.find(f => f.match(/^inuse\.\d+\.lock$/)) || null;
      const lockPid = lockFile ? parseInt(lockFile.match(/inuse\.(\d+)\.lock/)![1]) : null;

      sessions.push({
        id: workspace.id || entry,
        dir: sessionDir,
        cwd: workspace.cwd || sessionDir,
        summary: workspace.summary || '(no summary)',
        createdAt: workspace.createdAt ? new Date(workspace.createdAt) : st.birthtime,
        updatedAt: workspace.updatedAt ? new Date(workspace.updatedAt) : st.mtime,
        hasDb: files.includes('session.db'),
        hasPlan: files.includes('plan.md'),
        hasEvents: files.includes('events.jsonl'),
        lockFile,
        lockPid,
      });
    } catch {
      // Skip unparseable sessions
    }
  }

  // Sort by most recent first
  sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return sessions;
}

/**
 * Resolve a session from a user-supplied query. Matches, in priority order:
 *   1. session id prefix (the hash)
 *   2. project folder name, exact (case-insensitive)
 *   3. project folder name, substring (case-insensitive)
 * Within each tier the most recently updated session wins.
 */
export function findSession(sessions: SessionInfo[], query: string): SessionInfo | undefined {
  const mostRecent = (list: SessionInfo[]) =>
    [...list].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];

  const byId = sessions.filter(s => s.id.startsWith(query));
  if (byId.length > 0) return mostRecent(byId);

  const q = query.toLowerCase();
  const byFolderExact = sessions.filter(s => projectFolderName(s.cwd).toLowerCase() === q);
  if (byFolderExact.length > 0) return mostRecent(byFolderExact);

  const byFolderPartial = sessions.filter(s => projectFolderName(s.cwd).toLowerCase().includes(q));
  if (byFolderPartial.length > 0) return mostRecent(byFolderPartial);

  return undefined;
}
