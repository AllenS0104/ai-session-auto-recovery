import { existsSync, openSync } from 'fs';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { spawn } from 'child_process';
import { homedir } from 'os';
import { join } from 'path';

export interface DaemonStatus {
  running: boolean;
  pid: number | null;
  pidFile: string;
  logFile: string;
}

export async function startDaemon(options: { intervalSeconds: number; cwdOnly?: boolean }): Promise<DaemonStatus> {
  const baseDir = await ensureBaseDir();
  const pidFile = join(baseDir, 'watch.pid');
  const logFile = join(baseDir, 'watch.log');

  const existing = await getDaemonStatus();
  if (existing.running) {
    return existing;
  }

  const interval = String(Math.max(5, options.intervalSeconds));
  const scriptPath = process.argv[1];
  const args = buildSpawnArgs(scriptPath, interval, !!options.cwdOnly);
  const logFd = openSync(logFile, 'a');

  const child = spawn(args.command, args.args, {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });

  child.unref();
  await writeFile(pidFile, String(child.pid), 'utf-8');

  return {
    running: true,
    pid: child.pid ?? null,
    pidFile,
    logFile,
  };
}

export async function stopDaemon(): Promise<DaemonStatus> {
  const status = await getDaemonStatus();
  if (!status.running || status.pid === null) {
    if (existsSync(status.pidFile)) {
      await unlink(status.pidFile).catch(() => undefined);
    }
    return { ...status, running: false, pid: null };
  }

  try {
    process.kill(status.pid);
  } catch {
    // Ignore and clean up stale pidfile below.
  }

  await unlink(status.pidFile).catch(() => undefined);
  return { ...status, running: false, pid: null };
}

export async function getDaemonStatus(): Promise<DaemonStatus> {
  const baseDir = await ensureBaseDir();
  const pidFile = join(baseDir, 'watch.pid');
  const logFile = join(baseDir, 'watch.log');

  if (!existsSync(pidFile)) {
    return { running: false, pid: null, pidFile, logFile };
  }

  try {
    const pid = Number.parseInt((await readFile(pidFile, 'utf-8')).trim(), 10);
    if (!Number.isFinite(pid) || !isProcessAlive(pid)) {
      await unlink(pidFile).catch(() => undefined);
      return { running: false, pid: null, pidFile, logFile };
    }
    return { running: true, pid, pidFile, logFile };
  } catch {
    return { running: false, pid: null, pidFile, logFile };
  }
}

async function ensureBaseDir(): Promise<string> {
  const dir = join(homedir(), '.asrp');
  await mkdir(dir, { recursive: true });
  return dir;
}

function buildSpawnArgs(scriptPath: string, interval: string, cwdOnly: boolean): { command: string; args: string[] } {
  const baseArgs = ['watch', '--interval', interval, '--quiet'];
  if (cwdOnly) baseArgs.push('--cwd-only');

  if (scriptPath.toLowerCase().endsWith('.ts')) {
    return {
      command: 'npx.cmd',
      args: ['tsx', scriptPath, ...baseArgs],
    };
  }

  return {
    command: process.execPath,
    args: [scriptPath, ...baseArgs],
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
