import type { SessionInfo } from '../scanner.js';

export interface DetectionResult {
  status: 'active' | 'completed' | 'interrupted' | 'stale';
  pid: number | null;
  lastActivity: Date;
  reason: string;
}

export async function detectStatus(session: SessionInfo): Promise<DetectionResult> {
  const { lockFile, lockPid, updatedAt } = session;

  // No lock file → completed normally
  if (!lockFile || lockPid === null) {
    return {
      status: 'completed',
      pid: null,
      lastActivity: updatedAt,
      reason: 'No lock file — session ended normally',
    };
  }

  // Lock file exists — check if process is alive
  if (isProcessAlive(lockPid)) {
    return {
      status: 'active',
      pid: lockPid,
      lastActivity: new Date(),
      reason: `Process ${lockPid} is still running`,
    };
  }

  // Process is dead but lock file exists → interrupted!
  const hoursSince = (Date.now() - updatedAt.getTime()) / 3600000;

  if (hoursSince > 168) { // 7 days
    return {
      status: 'stale',
      pid: lockPid,
      lastActivity: updatedAt,
      reason: `Interrupted ${Math.floor(hoursSince / 24)} days ago (too old)`,
    };
  }

  return {
    status: 'interrupted',
    pid: lockPid,
    lastActivity: updatedAt,
    reason: `Process ${lockPid} died without cleanup`,
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // Signal 0 = check only, don't kill
    return true;
  } catch {
    return false;
  }
}
