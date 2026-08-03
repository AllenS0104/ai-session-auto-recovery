#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import { scanSessions, findSession } from './scanner.js';
import { detectStatus } from './recovery/detector.js';
import { buildRecoveryContext } from './recovery/context-builder.js';
import {
  formatCommandHints,
  formatIncidentDashboard,
  formatIncidentList,
  formatSessionList,
  formatStatus,
  formatRecoveryContext,
} from './recovery/formatter.js';
import { runWatch } from './watch.js';
import { getDaemonStatus, startDaemon, stopDaemon } from './daemon.js';
import { isSamePath, projectFolderName } from './path-utils.js';
import { pushRecoveryToMindkeep } from './bridge/mindkeep.js';
import { buildAsrpPackage, validateAsrpPackage } from './protocol.js';
import { cleanRecoveries, parseOlderThanDays } from './clean.js';
import { runDoctor } from './doctor.js';
import { writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { createInterface } from 'readline';
import {
  dismissIncident,
  getLatestOpenIncident,
  listIncidents,
  observeIncidentScan,
  type IncidentScanItem,
} from './incidents.js';
import { disableAutoStart, enableAutoStart, getAutoStartStatus } from './autostart.js';

const program = new Command();

program
  .name('asrp')
  .description('AI Session Recovery Protocol — Recover interrupted AI CLI sessions')
  .version('0.2.0')
  .action(async () => {
    const items = await scanWithStatus();
    await observeIncidentScan(items);
    let incident = await getLatestOpenIncident();
    if (!incident) {
      await observeIncidentScan(items, { discoverUntracked: true });
      incident = await getLatestOpenIncident();
    }
    const protection = await getAutoStartStatus();

    if (!incident) {
      console.log(chalk.green('\n✅ No recent unexpected interruption needs attention.\n'));
      if (protection.supported && !protection.enabled) {
        console.log(chalk.dim('Automatic protection is off. Run `asrp enable` to enable it.\n'));
      }
      console.log(formatCommandHints());
      return;
    }

    const sessionById = new Map(items.map(item => [item.session.id, item.session]));
    const affectedWork = await Promise.all(
      incident.sessions.map(async affected => {
        const session = sessionById.get(affected.sessionId);
        return {
          affected,
          context: session ? await buildRecoveryContext(session) : null,
        };
      })
    );

    console.log(formatIncidentDashboard(incident, affectedWork));
    console.log(formatCommandHints({ incidentId: incident.id }));
    if (protection.supported && !protection.enabled) {
      console.log(chalk.dim('Automatic protection is off. Run `asrp enable` to protect future work.'));
    }
  });

program
  .command('status')
  .description('Scan for interrupted sessions and show summary')
  .action(async () => {
    const sessions = await scanSessions();
    const interrupted = [];
    const active = [];

    for (const session of sessions) {
      const status = await detectStatus(session);
      if (status.status === 'interrupted') {
        interrupted.push({ session, detection: status });
      } else if (status.status === 'active') {
        active.push({ session, detection: status });
      }
    }

    if (interrupted.length === 0) {
      console.log(chalk.green('✅ No interrupted sessions found.'));
      if (active.length > 0) {
        console.log(chalk.dim(`   (${active.length} active session(s) running)`));
      }
      return;
    }

    console.log(chalk.yellow(`⚠️  ${interrupted.length} interrupted session(s) found:\n`));
    for (const { session, detection } of interrupted) {
      console.log(formatStatus(session, detection));
    }
    console.log(chalk.dim(`\nRun ${chalk.white('asrp recover <session-id>')} to generate recovery context`));
  });

program
  .command('incidents')
  .description('List recorded interruption incidents')
  .option('--open', 'Show only incidents that have not been dismissed')
  .action(async (options: { open?: boolean }) => {
    const incidents = await listIncidents();
    console.log(formatIncidentList(options.open ? incidents.filter(item => !item.dismissedAt) : incidents));
  });

program
  .command('dismiss [incidentId]')
  .description('Dismiss an interruption incident (defaults to the latest open incident)')
  .action(async (incidentId?: string) => {
    const incident = await dismissIncident(incidentId);
    if (!incident) {
      console.error(chalk.red(`❌ Incident not found${incidentId ? `: ${incidentId}` : ''}`));
      process.exitCode = 1;
      return;
    }
    console.log(chalk.green(`✅ Dismissed incident ${incident.id}`));
  });

program
  .command('list')
  .description('List all sessions')
  .option('--full', 'Show full (untruncated) locations, including the session-state directory')
  .action(async (options: { full?: boolean }) => {
    const sessions = await scanSessions();
    const results = [];
    for (const session of sessions) {
      const status = await detectStatus(session);
      results.push({ session, detection: status });
    }
    console.log(formatSessionList(results, { full: options.full }));
  });

program
  .command('recover [sessionId]')
  .description('Generate recovery context for an interrupted session (sessionId = hash prefix or project folder name)')
  .option('--copy', 'Copy recovery context to clipboard')
  .option('--json', 'Output as JSON instead of markdown')
  .option('--mindkeep', 'Also persist a session recap into mindkeep (long-term memory)')
  .option('--mindkeep-facts', 'When pushing to mindkeep, also emit todos/last request as facts')
  .action(async (sessionId: string | undefined, options: { copy?: boolean; json?: boolean; mindkeep?: boolean; mindkeepFacts?: boolean }) => {
    const sessions = await scanSessions();

    let target;
    if (sessionId) {
      target = findSession(sessions, sessionId);
      if (!target) {
        console.error(chalk.red(`❌ Session not found: ${sessionId}`));
        console.log(chalk.dim('Try a hash prefix or project folder name. Run `asrp list` to see all sessions.'));
        process.exit(1);
      }
    } else {
      // Auto-select: most recent interrupted session in current cwd
      const cwd = process.cwd();
      const interrupted = [];
      for (const session of sessions) {
        const status = await detectStatus(session);
        if (status.status === 'interrupted') {
          interrupted.push({ session, detection: status });
        }
      }

      if (interrupted.length === 0) {
        console.log(chalk.green('✅ No interrupted sessions to recover.'));
        return;
      }

      // Prefer same cwd, then most recent
      const sameCwd = interrupted.filter(i => isSamePath(i.session.cwd, cwd));
      target = (sameCwd.length > 0 ? sameCwd : interrupted)
        .sort((a, b) => b.session.updatedAt.getTime() - a.session.updatedAt.getTime())[0]
        .session;

      console.log(chalk.dim(`Auto-selected: 📁 ${projectFolderName(target.cwd)} (${target.id.slice(0, 8)})\n`));
    }

    const context = await buildRecoveryContext(target);
    const output = options.json
      ? JSON.stringify(context, null, 2)
      : formatRecoveryContext(context);

    if (options.copy) {
      try {
        const { default: clipboard } = await import('clipboardy');
        await clipboard.write(output);
        console.log(chalk.green('✅ Recovery context copied to clipboard!'));
        console.log(chalk.dim('Paste it into your new AI CLI session.\n'));
      } catch {
        console.error(chalk.yellow('⚠️  Clipboard not available, printing to stdout instead:\n'));
      }
    }

    console.log(output);

    if (options.mindkeep || options.mindkeepFacts) {
      const result = await pushRecoveryToMindkeep(context, { emitFacts: options.mindkeepFacts });
      if (result.ok) {
        console.log(
          chalk.green(
            `\n🧠 Saved recap to mindkeep (project ${result.projectId}, session row #${result.sessionRowId}` +
              (result.factsWritten ? `, +${result.factsWritten} facts` : '') +
              ')'
          )
        );
      } else {
        console.error(chalk.yellow(`\n⚠️  mindkeep push skipped: ${result.error}`));
      }
    }
  });

program
  .command('inspect <sessionId>')
  .description('Show detailed info about a session (sessionId = hash prefix or project folder name)')
  .action(async (sessionId: string) => {
    const sessions = await scanSessions();
    const target = findSession(sessions, sessionId);
    if (!target) {
      console.error(chalk.red(`❌ Session not found: ${sessionId}`));
      console.log(chalk.dim('Try a hash prefix or project folder name. Run `asrp list` to see all sessions.'));
      process.exit(1);
    }

    const status = await detectStatus(target);
    const context = await buildRecoveryContext(target);

    console.log(chalk.bold('\n📋 Session Details\n'));
    console.log(formatStatus(target, status));
    console.log(chalk.bold('\n📄 Full Recovery Context:\n'));
    console.log(formatRecoveryContext(context));
  });

program
  .command('watch')
  .description('Continuously monitor Copilot sessions and auto-generate recovery artifacts')
  .option('--interval <seconds>', 'Polling interval in seconds', '30')
  .option('--once', 'Run one scan and exit')
  .option('--quiet', 'Reduce console output')
  .option('--cwd-only', 'Only watch sessions for the current working directory')
  .option('--mindkeep', 'Auto-push each newly captured interrupted session as a mindkeep recap')
  .option('--guard-only', 'Skip active-session snapshots and capture full context only after interruption')
  .action(async (options: { interval: string; once?: boolean; quiet?: boolean; cwdOnly?: boolean; mindkeep?: boolean; guardOnly?: boolean }) => {
    const intervalSeconds = Number.parseInt(options.interval, 10);

    await runWatch({
      intervalSeconds: Number.isFinite(intervalSeconds) ? intervalSeconds : 30,
      once: options.once,
      quiet: options.quiet,
      cwdOnly: options.cwdOnly,
      mindkeep: options.mindkeep,
      guardOnly: options.guardOnly,
    });
  });

program
  .command('start')
  .description('Start the ASRP watcher in the background')
  .option('--interval <seconds>', 'Polling interval in seconds', '30')
  .option('--cwd-only', 'Only watch sessions for the current working directory')
  .action(async (options: { interval: string; cwdOnly?: boolean }) => {
    const intervalSeconds = Number.parseInt(options.interval, 10);
    const status = await startDaemon({
      intervalSeconds: Number.isFinite(intervalSeconds) ? intervalSeconds : 30,
      cwdOnly: options.cwdOnly,
    });

    console.log(chalk.green('✅ ASRP background watcher is running'));
    console.log(chalk.dim(`   PID: ${status.pid ?? 'unknown'}`));
    console.log(chalk.dim(`   PID file: ${status.pidFile}`));
    console.log(chalk.dim(`   Log file: ${status.logFile}`));
  });

program
  .command('enable')
  .description('Enable silent ASRP protection at Windows logon and start it now')
  .option('--interval <seconds>', 'Polling interval in seconds', '30')
  .action(async (options: { interval: string }) => {
    const parsed = Number.parseInt(options.interval, 10);
    const status = await enableAutoStart({
      intervalSeconds: Number.isFinite(parsed) ? parsed : 30,
    });
    if (!status.supported) {
      console.error(chalk.red(`❌ ${status.detail}`));
      process.exitCode = 1;
      return;
    }
    console.log(chalk.green('✅ Automatic ASRP protection enabled'));
    console.log(chalk.dim(`   Startup file: ${status.startupFile}`));
  });

program
  .command('disable')
  .description('Disable automatic ASRP protection and stop the background watcher')
  .action(async () => {
    const status = await disableAutoStart();
    if (!status.supported) {
      console.error(chalk.red(`❌ ${status.detail}`));
      process.exitCode = 1;
      return;
    }
    console.log(chalk.green('✅ Automatic ASRP protection disabled'));
  });

program
  .command('protection')
  .description('Show automatic protection and background watcher status')
  .action(async () => {
    const [autoStart, daemon] = await Promise.all([getAutoStartStatus(), getDaemonStatus()]);
    console.log(chalk.bold('\n🛡 ASRP Protection\n'));
    console.log(`  Automatic startup: ${autoStart.enabled ? chalk.green('enabled') : chalk.yellow('disabled')}`);
    console.log(`  Background watcher: ${daemon.running ? chalk.green(`running (PID ${daemon.pid})`) : chalk.yellow('not running')}`);
    console.log(chalk.dim(`  ${autoStart.detail}`));
  });

program
  .command('stop')
  .description('Stop the ASRP background watcher')
  .action(async () => {
    const status = await stopDaemon();
    console.log(chalk.green('🛑 ASRP background watcher stopped'));
    console.log(chalk.dim(`   Log file: ${status.logFile}`));
  });

program
  .command('bg-status')
  .description('Show background watcher status')
  .action(async () => {
    const status = await getDaemonStatus();
    if (!status.running) {
      console.log(chalk.yellow('ASRP background watcher is not running.'));
      console.log(chalk.dim(`PID file: ${status.pidFile}`));
      return;
    }

    console.log(chalk.green('ASRP background watcher is running.'));
    console.log(chalk.dim(`PID: ${status.pid}`));
    console.log(chalk.dim(`PID file: ${status.pidFile}`));
    console.log(chalk.dim(`Log file: ${status.logFile}`));
  });

program
  .command('export [sessionId]')
  .description('Export a session as a portable ASRP standard package (JSON)')
  .option('-o, --output <file>', 'Write the package to a file instead of stdout')
  .option('--force', 'Overwrite the output file if it already exists')
  .option('--source-tool <name>', 'Override the source_tool label', 'copilot-cli')
  .action(async (sessionId: string | undefined, options: { output?: string; force?: boolean; sourceTool?: string }) => {
    const sessions = await scanSessions();

    let target;
    if (sessionId) {
      target = findSession(sessions, sessionId);
    } else {
      // Auto-select most recent interrupted session in current cwd, else most recent overall
      const cwd = process.cwd();
      const interrupted = [];
      for (const session of sessions) {
        const status = await detectStatus(session);
        if (status.status === 'interrupted') interrupted.push(session);
      }
      const pool = interrupted.length > 0 ? interrupted : sessions;
      const sameCwd = pool.filter(s => isSamePath(s.cwd, cwd));
      target = (sameCwd.length > 0 ? sameCwd : pool).sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
      )[0];
        if (target) {
          // Notice goes to stderr so stdout stays clean JSON when piping.
          console.error(
            chalk.dim(
              `Auto-selected: 📁 ${projectFolderName(target.cwd)} (${target.id.slice(0, 8)})` +
                `${interrupted.length === 0 ? ' — no interrupted session, using most recent' : ''}`
            )
          );
        }
      }

    if (!target) {
      console.error(chalk.red(`❌ Session not found${sessionId ? `: ${sessionId}` : ''}`));
      console.log(chalk.dim('Run `asrp list` to see all sessions.'));
      process.exit(1);
    }

    const context = await buildRecoveryContext(target);
    const pkg = buildAsrpPackage(context, { sourceTool: options.sourceTool });

    const validation = validateAsrpPackage(pkg);
    if (!validation.valid) {
      console.error(chalk.red('❌ Refusing to export an invalid ASRP package:'));
      for (const err of validation.errors) console.error(chalk.red(`   • ${err}`));
      process.exit(1);
    }

    const json = JSON.stringify(pkg, null, 2);

    if (options.output) {
      if (!options.force && existsSync(options.output)) {
        console.error(chalk.red(`❌ ${options.output} already exists. Re-run with --force to overwrite.`));
        process.exit(1);
      }
      await writeFile(options.output, json, 'utf-8');
      console.log(chalk.green(`✅ Exported ASRP package (format ${pkg.format_version}) → ${options.output}`));
      console.log(chalk.dim(`   Session: ${projectFolderName(target.cwd)} (${target.id.slice(0, 8)})`));
    } else {
      console.log(json);
    }
  });

program
  .command('clean')
  .description('Prune old ASRP recovery artifacts from ~/.asrp/recoveries')
  .option('--older-than <age>', 'Age threshold, e.g. 30d, 12h, 2w', '30d')
  .option('--dry-run', 'Show what would be removed without deleting')
  .option('-y, --yes', 'Skip the confirmation prompt (required for non-interactive delete)')
  .action(async (options: { olderThan?: string; dryRun?: boolean; yes?: boolean }) => {
    const parsed = parseOlderThanDays(options.olderThan);
    if (parsed === null) {
      console.error(chalk.red(`❌ Could not understand --older-than "${options.olderThan}". Use forms like 30d, 12h, 2w.`));
      process.exit(1);
    }
    if (parsed <= 0) {
      console.error(chalk.red(`❌ --older-than must be greater than 0 (got "${options.olderThan}"). Refusing to delete everything.`));
      process.exit(1);
    }
    const olderThanDays = parsed;

    // First pass is always a dry run so we can preview and confirm before deleting.
    const preview = await cleanRecoveries({ olderThanDays, dryRun: true });

    if (preview.removed.length === 0) {
      console.log(chalk.green(`✅ Nothing to clean (kept ${preview.kept} artifact(s) newer than ${options.olderThan}).`));
      console.log(chalk.dim(`   Dir: ${preview.recoveryDir}`));
      return;
    }

    console.log(chalk.yellow(`${options.dryRun ? '🔍 Would remove' : '🧹 About to remove'} ${preview.removed.length} artifact(s) older than ${options.olderThan}:`));
    for (const c of preview.removed) {
      console.log(chalk.dim(`   • ${c.path} (${c.ageDays.toFixed(1)}d old)`));
    }

    if (options.dryRun) {
      console.log(chalk.dim(`\nDry run — nothing deleted. Re-run without --dry-run to delete (${preview.kept} newer artifact(s) would be kept).`));
      return;
    }

    // Destructive: require explicit confirmation.
    if (!options.yes) {
      if (!process.stdin.isTTY) {
        console.error(chalk.red('❌ Refusing to delete without confirmation in a non-interactive shell. Re-run with --yes (or --dry-run to preview).'));
        process.exit(1);
      }
      const confirmed = await confirm(`Delete these ${preview.removed.length} file(s)? This cannot be undone. [y/N] `);
      if (!confirmed) {
        console.log(chalk.dim('Aborted. Nothing was deleted.'));
        return;
      }
    }

    const result = await cleanRecoveries({ olderThanDays });
    console.log(chalk.yellow(`🧹 Removed ${result.removed.length} artifact(s). Kept ${result.kept} newer artifact(s).`));
  });

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer: string = await new Promise(resolve => rl.question(question, resolve));
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

program
  .command('doctor')
  .description('Check your environment is ready to recover sessions')
  .action(async () => {
    const report = await runDoctor();
    console.log(chalk.bold('\n🩺 ASRP environment check\n'));
    for (const check of report.checks) {
      const icon = check.level === 'ok' ? chalk.green('✓') : check.level === 'warn' ? chalk.yellow('!') : chalk.red('✗');
      console.log(`  ${icon} ${check.name.padEnd(24)} ${chalk.dim(check.detail)}`);
    }
    console.log(chalk.dim('\n  Legend: ✓ ready   ! optional/not ready (non-blocking)   ✗ must fix'));
    if (report.ok) {
      console.log(chalk.green('\n✅ Ready. Try `asrp status` to scan for interrupted sessions.'));
    } else {
      console.log(chalk.red('\n❌ Some checks failed — fix the ✗ items above, then re-run `asrp doctor`.'));
      process.exitCode = 1;
    }
  });

program.parse();

async function scanWithStatus(): Promise<IncidentScanItem[]> {
  const sessions = await scanSessions();
  return Promise.all(
    sessions.map(async session => ({
      session,
      detection: await detectStatus(session),
    }))
  );
}
