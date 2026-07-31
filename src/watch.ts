import { homedir } from 'os';
import { join } from 'path';
import { mkdir, writeFile } from 'fs/promises';
import chalk from 'chalk';
import { scanSessions, type SessionInfo } from './scanner.js';
import { detectStatus } from './recovery/detector.js';
import { buildRecoveryContext, type RecoveryContext } from './recovery/context-builder.js';
import { formatRecoveryContext } from './recovery/formatter.js';
import { isSamePath } from './path-utils.js';
import { pushRecoveryToMindkeep } from './bridge/mindkeep.js';
import { observeIncidentScan } from './incidents.js';
import { writeDaemonHeartbeat } from './daemon.js';

export interface WatchOptions {
  intervalSeconds: number;
  once?: boolean;
  quiet?: boolean;
  cwdOnly?: boolean;
  mindkeep?: boolean;
  guardOnly?: boolean;
}

interface RecoveryIndexEntry {
  sessionId: string;
  summary: string;
  cwd: string;
  updatedAt: string;
  status: string;
  markdownPath: string;
  jsonPath: string;
}

export async function runWatch(options: WatchOptions): Promise<void> {
  const intervalMs = Math.max(5, options.intervalSeconds) * 1000;
  const recoveryDir = await ensureRecoveryDir();
  const seen = new Map<string, string>();

  if (!options.quiet) {
    console.log(chalk.cyan('👀 ASRP watch mode started'));
    console.log(chalk.dim(`   Watching: ${join(homedir(), '.copilot', 'session-state')}`));
    console.log(chalk.dim(`   Artifacts: ${recoveryDir}`));
    console.log(chalk.dim(`   Interval: ${Math.round(intervalMs / 1000)}s`));
    if (options.cwdOnly) {
      console.log(chalk.dim(`   Filter: ${process.cwd()}`));
    }
    if (options.guardOnly) {
      console.log(chalk.dim('   Mode: silent guard (full snapshots only after interruption)'));
    }
    console.log('');
  }

  do {
    await writeDaemonHeartbeat();
    const entries = await scanAndSnapshot({
      quiet: options.quiet,
      cwdOnly: options.cwdOnly,
      seen,
      recoveryDir,
      mindkeep: options.mindkeep,
      guardOnly: options.guardOnly,
    });

    await writeIndex(recoveryDir, entries);
    await writeDaemonHeartbeat();

    if (options.once) {
      if (!options.quiet) {
        console.log(chalk.green('✅ Watch scan complete.'));
      }
      return;
    }

    await delay(intervalMs);
  } while (true);
}

async function scanAndSnapshot(args: {
  quiet?: boolean;
  cwdOnly?: boolean;
  seen: Map<string, string>;
  recoveryDir: string;
  mindkeep?: boolean;
  guardOnly?: boolean;
}): Promise<RecoveryIndexEntry[]> {
  const { quiet, cwdOnly, seen, recoveryDir, mindkeep, guardOnly } = args;
  const cwd = process.cwd();
  const sessions = await scanSessions();
  const filtered = cwdOnly ? sessions.filter(session => isSamePath(session.cwd, cwd)) : sessions;
  const detected = await Promise.all(
    filtered.map(async session => ({
      session,
      detection: await detectStatus(session),
    }))
  );
  await observeIncidentScan(detected);

  const entries: RecoveryIndexEntry[] = [];

  for (const { session, detection } of detected) {
    if (detection.status !== 'interrupted' && detection.status !== 'active') {
      continue;
    }

    const key = `${detection.status}:${session.updatedAt.toISOString()}`;
    const prev = seen.get(session.id);
    const isNew = prev !== key;

    if (guardOnly && detection.status === 'active') {
      seen.set(session.id, key);
      continue;
    }

    const context = await buildRecoveryContext(session);
    const artifact = await writeRecoveryArtifacts(recoveryDir, session, context);

    entries.push({
      sessionId: session.id,
      summary: session.summary,
      cwd: session.cwd,
      updatedAt: session.updatedAt.toISOString(),
      status: detection.status,
      markdownPath: artifact.markdownPath,
      jsonPath: artifact.jsonPath,
    });

    if (isNew && !quiet) {
      const label = detection.status === 'interrupted' ? '⚠ Interrupted session captured' : 'ℹ Active session snapshot updated';
      const color = detection.status === 'interrupted' ? chalk.yellow : chalk.cyan;
      console.log(color(`${label}: ${session.summary}`));
      console.log(chalk.dim(`  ID: ${session.id}`));
      console.log(chalk.dim(`  Recovery file: ${artifact.markdownPath}`));
      console.log('');
    }

    if (mindkeep && isNew && detection.status === 'interrupted') {
      const result = await pushRecoveryToMindkeep(context);
      if (!quiet) {
        if (result.ok) {
          console.log(chalk.green(`  🧠 mindkeep recap saved (project ${result.projectId}, row #${result.sessionRowId})`));
        } else {
          console.log(chalk.yellow(`  ⚠ mindkeep push skipped: ${result.error}`));
        }
        console.log('');
      }
    }

    seen.set(session.id, key);
  }

  return entries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

async function ensureRecoveryDir(): Promise<string> {
  const dir = join(homedir(), '.asrp', 'recoveries');
  await mkdir(dir, { recursive: true });
  return dir;
}

async function writeRecoveryArtifacts(recoveryDir: string, session: SessionInfo, context: RecoveryContext) {
  const safeId = session.id.replace(/[^a-zA-Z0-9-_]/g, '_');
  const mdPath = join(recoveryDir, `${safeId}.md`);
  const jsonPath = join(recoveryDir, `${safeId}.json`);

  await writeFile(mdPath, formatRecoveryContext(context), 'utf-8');
  await writeFile(jsonPath, JSON.stringify(context, null, 2), 'utf-8');

  return { markdownPath: mdPath, jsonPath };
}

async function writeIndex(recoveryDir: string, entries: RecoveryIndexEntry[]): Promise<void> {
  const indexPath = join(recoveryDir, 'index.json');
  await writeFile(indexPath, JSON.stringify({ updatedAt: new Date().toISOString(), entries }, null, 2), 'utf-8');
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
