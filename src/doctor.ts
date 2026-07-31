import { homedir } from 'os';
import { join } from 'path';
import { access, mkdir, readdir } from 'fs/promises';
import { constants } from 'fs';
import { scanSessions } from './scanner.js';
import { resolveMindkeepPython } from './bridge/mindkeep.js';
import { getAutoStartStatus } from './autostart.js';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  level: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
}

const MIN_NODE_MAJOR = 18;

/**
 * Environment self-diagnosis for first-run / dogfooding users. Read-only except
 * for creating the (empty) ~/.asrp directory to verify it is writable.
 */
export async function runDoctor(): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  // 1. Node version
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  checks.push({
    name: 'Node.js',
    ok: nodeMajor >= MIN_NODE_MAJOR,
    level: nodeMajor >= MIN_NODE_MAJOR ? 'ok' : 'fail',
    detail:
      nodeMajor >= MIN_NODE_MAJOR
        ? `v${process.versions.node}`
        : `v${process.versions.node} (needs >= ${MIN_NODE_MAJOR})`,
  });

  // 2. Copilot session directory + how many sessions are discoverable
  const sessionRoot = join(homedir(), '.copilot', 'session-state');
  let sessionRootExists = true;
  try {
    await access(sessionRoot, constants.R_OK);
  } catch {
    sessionRootExists = false;
  }
  if (!sessionRootExists) {
    checks.push({
      name: 'Copilot session dir',
      ok: false,
      level: 'warn',
      detail: `not found at ${sessionRoot} — start a Copilot CLI session first`,
    });
  } else {
    const sessions = await scanSessions();
    checks.push({
      name: 'Copilot session dir',
      ok: true,
      level: sessions.length > 0 ? 'ok' : 'warn',
      detail:
        sessions.length > 0
          ? `${sessions.length} session(s) discoverable`
          : `readable but no parseable sessions yet`,
    });
  }

  // 3. Recovery artifact dir is writable
  const recoveryDir = join(homedir(), '.asrp', 'recoveries');
  let recoveryWritable = true;
  let recoveryDetail = recoveryDir;
  try {
    await mkdir(recoveryDir, { recursive: true });
    await access(recoveryDir, constants.W_OK);
    const files = await readdir(recoveryDir).catch(() => []);
    recoveryDetail = `${recoveryDir} (${files.length} artifact(s))`;
  } catch (err) {
    recoveryWritable = false;
    recoveryDetail = `${recoveryDir} — not writable (${(err as Error).message})`;
  }
  checks.push({
    name: 'Recovery artifacts dir',
    ok: recoveryWritable,
    level: recoveryWritable ? 'ok' : 'fail',
    detail: recoveryDetail,
  });

  // 4. Clipboard (optional, for `recover --copy`)
  let clipboardOk = true;
  try {
    await import('clipboardy');
  } catch {
    clipboardOk = false;
  }
  checks.push({
    name: 'Clipboard (--copy)',
    ok: clipboardOk,
    level: clipboardOk ? 'ok' : 'warn',
    detail: clipboardOk ? 'available' : 'clipboardy not loadable — --copy will fall back to stdout',
  });

  // 5. Silent automatic protection
  const protection = await getAutoStartStatus();
  checks.push({
    name: 'Automatic protection',
    ok: protection.enabled,
    level: protection.enabled ? 'ok' : 'warn',
    detail: protection.supported ? protection.detail : protection.detail,
  });

  // 6. mindkeep bridge (optional, long-term memory)
  const mk = resolveMindkeepPython();
  checks.push({
    name: 'mindkeep bridge',
    ok: true,
    level: mk ? 'ok' : 'warn',
    detail: mk ? `detected (${mk})` : 'not installed — --mindkeep will be skipped',
  });

  const ok = checks.every(c => c.level !== 'fail');
  return { checks, ok };
}
