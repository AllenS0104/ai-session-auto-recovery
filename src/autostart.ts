import { homedir } from 'os';
import { dirname, join } from 'path';
import { access, mkdir, unlink, writeFile } from 'fs/promises';
import { constants } from 'fs';
import { startDaemon, stopDaemon } from './daemon.js';

const STARTUP_FILE_NAME = 'ASRP Watcher.vbs';

export interface AutoStartStatus {
  supported: boolean;
  enabled: boolean;
  startupFile: string | null;
  detail: string;
}

export async function getAutoStartStatus(): Promise<AutoStartStatus> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      enabled: false,
      startupFile: null,
      detail: 'Automatic logon startup is currently available on Windows only',
    };
  }

  const startupFile = getWindowsStartupFile();
  const enabled = await access(startupFile, constants.F_OK)
    .then(() => true)
    .catch(() => false);
  return {
    supported: true,
    enabled,
    startupFile,
    detail: enabled ? 'Silent protection starts at Windows logon' : 'Automatic protection is disabled',
  };
}

export async function enableAutoStart(options: { intervalSeconds: number }): Promise<AutoStartStatus> {
  const status = await getAutoStartStatus();
  if (!status.supported || !status.startupFile) return status;

  const intervalSeconds = Math.max(5, options.intervalSeconds);
  await mkdir(dirname(status.startupFile), { recursive: true });
  await writeFile(
    status.startupFile,
    buildWindowsStartupScript(process.execPath, process.argv[1], intervalSeconds),
    'utf-8'
  );
  await startDaemon({ intervalSeconds });
  return getAutoStartStatus();
}

export async function disableAutoStart(): Promise<AutoStartStatus> {
  const status = await getAutoStartStatus();
  if (!status.supported) return status;
  if (status.startupFile) {
    await unlink(status.startupFile).catch(() => undefined);
  }
  await stopDaemon();
  return getAutoStartStatus();
}

export function buildWindowsStartupScript(
  nodePath: string,
  scriptPath: string,
  intervalSeconds: number
): string {
  const command = [
    quoteWindowsArgument(nodePath),
    quoteWindowsArgument(scriptPath),
    'start',
    '--interval',
    String(Math.max(5, intervalSeconds)),
  ].join(' ');
  const escaped = command.replace(/"/g, '""');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run "${escaped}", 0, False`,
    '',
  ].join('\r\n');
}

function getWindowsStartupFile(): string {
  const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    STARTUP_FILE_NAME
  );
}

function quoteWindowsArgument(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}
