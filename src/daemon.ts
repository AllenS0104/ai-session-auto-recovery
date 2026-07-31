import { closeSync, existsSync, openSync } from 'fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises';
import { execFile, spawn } from 'child_process';
import { homedir, uptime } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface DaemonStatus {
  running: boolean;
  pid: number | null;
  startedAt: number | null;
  pidFile: string;
  logFile: string;
}

interface DaemonRecord {
  pid: number;
  token: string;
  intervalSeconds: number;
  startedAt: number;
}

interface DaemonHeartbeat {
  pid: number;
  token: string;
  timestamp: string;
  bootStartedAt: number;
}

export async function startDaemon(options: { intervalSeconds: number; cwdOnly?: boolean }): Promise<DaemonStatus> {
  const baseDir = await ensureBaseDir();
  const pidFile = join(baseDir, 'watch.pid');
  const logFile = join(baseDir, 'watch.log');
  const heartbeatFile = join(baseDir, 'watch.heartbeat.json');

  const existing = await getDaemonStatus();
  if (existing.running) {
    return existing;
  }

  const interval = String(Math.max(5, options.intervalSeconds));
  const token = randomUUID();
  const scriptPath = process.argv[1];
  const args = buildSpawnArgs(scriptPath, interval, !!options.cwdOnly);
  const logFd = openSync(logFile, 'a');

  const child = spawn(args.command, args.args, {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: {
      ...process.env,
      ASRP_DAEMON_TOKEN: token,
      ASRP_DAEMON_INTERVAL: interval,
    },
  });
  closeSync(logFd);

  child.unref();
  if (!child.pid) {
    throw new Error('ASRP watcher started without a process ID');
  }
  const startedAt = await getProcessStartedAt(child.pid);
  if (startedAt === null) {
    child.kill();
    throw new Error(`Could not verify ASRP watcher process ${child.pid}`);
  }
  const record: DaemonRecord = {
    pid: child.pid,
    token,
    intervalSeconds: Number.parseInt(interval, 10),
    startedAt,
  };
  await writeJsonAtomically(pidFile, record);
  await writeJsonAtomically(heartbeatFile, createHeartbeat(record.pid, record.token));

  return {
    running: true,
    pid: child.pid ?? null,
    startedAt,
    pidFile,
    logFile,
  };
}

export async function stopDaemon(): Promise<DaemonStatus> {
  const status = await getDaemonStatus();
  const heartbeatFile = join(homedir(), '.asrp', 'watch.heartbeat.json');
  if (!status.running || status.pid === null) {
    if (existsSync(status.pidFile)) {
      await unlink(status.pidFile).catch(() => undefined);
    }
    await unlink(heartbeatFile).catch(() => undefined);
    return { ...status, running: false, pid: null, startedAt: null };
  }

  if (status.startedAt === null) {
    throw new Error('Refusing to stop an ASRP watcher without verified process identity');
  }
  await stopVerifiedProcess(status.pid, status.startedAt);

  await unlink(status.pidFile).catch(() => undefined);
  await unlink(heartbeatFile).catch(() => undefined);
  return { ...status, running: false, pid: null, startedAt: null };
}

export async function getDaemonStatus(): Promise<DaemonStatus> {
  const baseDir = await ensureBaseDir();
  const pidFile = join(baseDir, 'watch.pid');
  const logFile = join(baseDir, 'watch.log');
  const heartbeatFile = join(baseDir, 'watch.heartbeat.json');

  if (!existsSync(pidFile)) {
    return { running: false, pid: null, startedAt: null, pidFile, logFile };
  }

  let record: Partial<DaemonRecord>;
  let heartbeat: Partial<DaemonHeartbeat>;
  try {
    record = JSON.parse(await readFile(pidFile, 'utf-8')) as Partial<DaemonRecord>;
    heartbeat = JSON.parse(await readFile(heartbeatFile, 'utf-8')) as Partial<DaemonHeartbeat>;
  } catch {
    await Promise.all([
      unlink(pidFile).catch(() => undefined),
      unlink(heartbeatFile).catch(() => undefined),
    ]);
    return { running: false, pid: null, startedAt: null, pidFile, logFile };
  }

  const pid = record.pid;
  const maxHeartbeatAge = Math.max(120, (record.intervalSeconds ?? 30) * 3 + 10) * 1000;
  const heartbeatAge = Date.now() - Date.parse(heartbeat.timestamp ?? '');
  const sameBoot = Math.abs((heartbeat.bootStartedAt ?? 0) - currentBootStartedAt()) < 5_000;
  const identityMatches =
    typeof pid === 'number' &&
    typeof record.token === 'string' &&
    typeof record.startedAt === 'number' &&
    heartbeat.pid === pid &&
    heartbeat.token === record.token;

  if (
    !identityMatches ||
    !sameBoot ||
    !Number.isFinite(heartbeatAge) ||
    heartbeatAge > maxHeartbeatAge ||
    !isProcessAlive(pid)
  ) {
    await Promise.all([
      unlink(pidFile).catch(() => undefined),
      unlink(heartbeatFile).catch(() => undefined),
    ]);
    return { running: false, pid: null, startedAt: null, pidFile, logFile };
  }

  const liveStartedAt = await getProcessStartedAt(pid);
  if (liveStartedAt === null) {
    throw new Error(`Could not verify the identity of ASRP watcher PID ${pid}`);
  }
  if (Math.abs(liveStartedAt - record.startedAt!) >= 2_000) {
    await Promise.all([
      unlink(pidFile).catch(() => undefined),
      unlink(heartbeatFile).catch(() => undefined),
    ]);
    return { running: false, pid: null, startedAt: null, pidFile, logFile };
  }
  return { running: true, pid, startedAt: record.startedAt!, pidFile, logFile };
}

export async function writeDaemonHeartbeat(): Promise<void> {
  const token = process.env.ASRP_DAEMON_TOKEN;
  if (!token) return;

  const baseDir = await ensureBaseDir();
  const pidFile = join(baseDir, 'watch.pid');
  const heartbeatFile = join(baseDir, 'watch.heartbeat.json');
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const record = JSON.parse(await readFile(pidFile, 'utf-8')) as Partial<DaemonRecord>;
      if (record.pid !== process.pid || record.token !== token) {
        throw new Error('ASRP daemon identity does not match its PID record');
      }
      await writeJsonAtomically(heartbeatFile, createHeartbeat(process.pid, token));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || attempt === 39) {
        throw error;
      }
      await delay(50);
    }
  }
}

async function ensureBaseDir(): Promise<string> {
  const dir = join(homedir(), '.asrp');
  await mkdir(dir, { recursive: true });
  return dir;
}

function buildSpawnArgs(scriptPath: string, interval: string, cwdOnly: boolean): { command: string; args: string[] } {
  const baseArgs = ['watch', '--interval', interval, '--quiet', '--guard-only'];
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

function createHeartbeat(pid: number, token: string): DaemonHeartbeat {
  return {
    pid,
    token,
    timestamp: new Date().toISOString(),
    bootStartedAt: currentBootStartedAt(),
  };
}

function currentBootStartedAt(): number {
  return Date.now() - uptime() * 1000;
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const tempPath = `${path}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify(value), 'utf-8');
  await rename(tempPath, path);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getProcessStartedAt(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'win32') {
      const command =
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime` +
        `.ToUniversalTime().ToString('o')`;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { windowsHide: true, timeout: 5_000 }
      );
      const parsed = Date.parse(stdout.trim());
      return Number.isFinite(parsed) ? parsed : null;
    }

    const { stdout } = await execFileAsync(
      'ps',
      ['-o', 'lstart=', '-p', String(pid)],
      { timeout: 5_000 }
    );
    const parsed = Date.parse(stdout.trim());
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function stopVerifiedProcess(pid: number, startedAt: number): Promise<void> {
  if (process.platform === 'win32') {
    const command = [
      `$expected = [DateTimeOffset]::FromUnixTimeMilliseconds(${Math.round(startedAt)}).UtcDateTime`,
      `$process = Get-Process -Id ${pid} -ErrorAction Stop`,
      `if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $expected).TotalMilliseconds) -ge 2000) { exit 3 }`,
      'Stop-Process -InputObject $process',
    ].join('; ');
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 5_000 }
    );
    return;
  }

  const liveStartedAt = await getProcessStartedAt(pid);
  if (liveStartedAt === null || Math.abs(liveStartedAt - startedAt) >= 2_000) {
    throw new Error(`Refusing to stop PID ${pid}: process identity changed`);
  }
  process.kill(pid);
}
