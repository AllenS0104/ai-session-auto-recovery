import chalk from 'chalk';
import type { SessionInfo } from '../scanner.js';
import type { DetectionResult } from './detector.js';
import type { RecoveryContext } from './context-builder.js';
import { projectFolderName, sessionLabel, isMeaningfulSummary, shortenPath, tildifyPath } from '../path-utils.js';
import type { Incident } from '../incidents.js';

export function formatStatus(session: SessionInfo, detection: DetectionResult): string {
  const statusIcon = {
    active: chalk.green('● ACTIVE'),
    completed: chalk.dim('✓ COMPLETED'),
    interrupted: chalk.red('⚠ INTERRUPTED'),
    stale: chalk.dim('✗ STALE'),
  }[detection.status];

  const age = formatAge(session.updatedAt);
  const folder = projectFolderName(session.cwd);

  const lines = [
    `  ${statusIcon}  ${chalk.bold('📁 ' + folder)}`,
  ];
  if (isMeaningfulSummary(session.summary)) {
    lines.push(`  ${chalk.dim('Task:')}     ${session.summary}`);
  }
  lines.push(
    `  ${chalk.dim('ID:')}       ${session.id.slice(0, 8)}...`,
    `  ${chalk.dim('Dir:')}      ${session.cwd}`,
    `  ${chalk.dim('Last:')}     ${session.updatedAt.toLocaleString()} (${age})`,
    `  ${chalk.dim('Reason:')}   ${detection.reason}`,
    `  ${chalk.dim('Data:')}     ${[
      session.hasDb ? 'SQLite' : null,
      session.hasPlan ? 'Plan' : null,
      session.hasEvents ? 'Events' : null,
    ].filter(Boolean).join(' + ') || 'none'}`,
    ''
  );

  return lines.join('\n');
}

export function formatSessionList(
  items: Array<{ session: SessionInfo; detection: DetectionResult }>,
  options: { full?: boolean } = {}
): string {
  if (items.length === 0) {
    return chalk.dim('No sessions found.');
  }

  const header = chalk.bold(`\n📋 All Sessions (${items.length})\n`);
  const rows = items.map(({ session, detection }) => {
    const icon = {
      active: chalk.green('●'),
      completed: chalk.dim('✓'),
      interrupted: chalk.red('⚠'),
      stale: chalk.dim('✗'),
    }[detection.status];

    const age = formatAge(session.updatedAt);
    const id = session.id.slice(0, 8);
    const folder = projectFolderName(session.cwd);
    const label = folder.length > 32 ? folder.slice(0, 29) + '...' : folder;
    const task = isMeaningfulSummary(session.summary)
      ? chalk.dim('  ' + (session.summary.length > 40 ? session.summary.slice(0, 37) + '...' : session.summary))
      : '';

    const line = `  ${icon} 📁 ${chalk.cyan(label.padEnd(32))} ${chalk.dim(id)} ${age.padStart(10)}${task}`;
    const location = options.full ? tildifyPath(session.cwd) : shortenPath(session.cwd, 70);
    const lines = [line, `      ${chalk.dim('↳ ' + location)}`];
    if (options.full) {
      lines.push(`      ${chalk.dim('· session: ' + tildifyPath(session.dir))}`);
    }
    return lines.join('\n');
  });

  return header + rows.join('\n') + '\n';
}

export function formatRecoveryContext(ctx: RecoveryContext): string {
  const lines: string[] = [];
  const sessionStatus = ctx.session.status || 'interrupted';
  const sessionStatusLabel = {
    active: 'active',
    completed: 'completed',
    interrupted: 'interrupted',
    stale: 'stale',
  }[sessionStatus];

  // Header
  lines.push('## 🔄 Session Recovery Context');
  lines.push('');
  lines.push(`**Project**: 📁 ${projectFolderName(ctx.session.cwd)}`);
  if (isMeaningfulSummary(ctx.session.summary)) {
    lines.push(`**Task**: ${ctx.session.summary}`);
  }
  lines.push(`**Directory**: ${ctx.session.cwd}`);
  lines.push(`**Last Active**: ${ctx.session.updatedAt.toLocaleString()} (${sessionStatusLabel})`);
  if (ctx.session.statusReason) {
    lines.push(`**Status Reason**: ${ctx.session.statusReason}`);
  }
  lines.push('');

  // Todos
  if (ctx.todos && ctx.todos.stats.total > 0) {
    const s = ctx.todos.stats;
    lines.push(`**Progress Snapshot**: ${s.done}/${s.total} done, ${s.inProgress} in progress, ${s.pending} pending, ${s.blocked} blocked`);
    lines.push('');
    lines.push(`### ✅ Progress (${s.done}/${s.total} done)`);
    lines.push('');

    const done = ctx.todos.todos.filter(t => t.status === 'done');
    const inProgress = ctx.todos.todos.filter(t => t.status === 'in_progress');
    const pending = ctx.todos.todos.filter(t => t.status === 'pending');
    const blocked = ctx.todos.todos.filter(t => t.status === 'blocked');

    if (done.length > 0) {
      lines.push('**Done:**');
      for (const t of done) lines.push(`- [x] ${t.title}`);
      lines.push('');
    }
    if (inProgress.length > 0) {
      lines.push('**In Progress:**');
      for (const t of inProgress) lines.push(`- [ ] → ${t.title}`);
      lines.push('');
    }
    if (pending.length > 0) {
      lines.push('**Pending:**');
      for (const t of pending) lines.push(`- [ ] ${t.title}`);
      lines.push('');
    }
    if (blocked.length > 0) {
      lines.push('**Blocked:**');
      for (const t of blocked) lines.push(`- [!] ${t.title}`);
      lines.push('');
    }
  }

  if (ctx.events && ctx.events.agentStats.total > 0) {
    lines.push(`**Virtual Agent Snapshot**: ${ctx.events.agentStats.total} total, ${ctx.events.agentStats.completed} completed, ${ctx.events.agentStats.failed} failed, ${ctx.events.agentStats.running} still running`);
    lines.push('');
    lines.push(`### 🤖 Virtual Agents (${ctx.events.agentStats.completed}/${ctx.events.agentStats.total} completed)`);
    lines.push('');

    for (const agent of ctx.events.recentAgents) {
      const statusLabel = {
        completed: 'done',
        failed: 'failed',
        running: 'in-flight',
      }[agent.status];

      let line = `- **${agent.agentDisplayName}** — ${statusLabel} — ${agent.task}`;
      const details: string[] = [];

      if (agent.totalToolCalls !== undefined) details.push(`${agent.totalToolCalls} tool calls`);
      if (agent.totalTokens !== undefined) details.push(`${agent.totalTokens} tokens`);
      if (agent.durationMs !== undefined) details.push(`${Math.round(agent.durationMs / 1000)}s`);

      if (details.length > 0) {
        line += ` (${details.join(', ')})`;
      }

      lines.push(line);

      if (agent.error) {
        lines.push(`  Error: ${agent.error}`);
      }
    }

    lines.push('');
  }

  // Plan
  if (ctx.plan) {
    lines.push('### 📋 Plan');
    lines.push('');
    const planContent = ctx.plan.length > 1800
      ? ctx.plan.slice(0, 1800) + '\n\n_(plan truncated, see original plan.md)_'
      : ctx.plan;
    lines.push(planContent);
    lines.push('');
  }

  // User messages
  if (ctx.events && ctx.events.userMessages.length > 0) {
    lines.push('### 💬 Last User Requests');
    lines.push('');
    for (let i = 0; i < ctx.events.userMessages.length; i++) {
      lines.push(`${i + 1}. "${ctx.events.userMessages[i]}"`);
    }
    lines.push('');
  }

  // Recent file changes
  if (ctx.events && ctx.events.recentFileChanges.length > 0) {
    lines.push('### 📝 Recent File Changes');
    lines.push('');
    for (const fc of ctx.events.recentFileChanges) {
      lines.push(`- ${fc.path} (${fc.action})`);
    }
    lines.push('');
  }

  // Stats
  if (ctx.events) {
    lines.push('### 📊 Session Stats');
    lines.push('');
    lines.push(`- Total events: ${ctx.events.totalEvents}`);
    lines.push(`- Time range: ${ctx.events.timeRange.first} → ${ctx.events.timeRange.last}`);
    lines.push(`- User messages: ${ctx.events.eventCounts['user.message'] || 0}`);
    lines.push(`- Tool calls: ${ctx.events.eventCounts['tool.execution_start'] || 0}`);
    lines.push(`- Virtual agents: ${ctx.events.agentStats.total}`);
    lines.push(`- Agent failures: ${ctx.events.agentStats.failed}`);
    lines.push(`- Plan changes: ${ctx.events.planChanges}`);
    if (ctx.events.errors > 0) {
      lines.push(`- Errors: ${ctx.events.errors}`);
    }
    lines.push('');
  }

  // Recovery hint
  lines.push('### 🎯 Recovery Hint');
  lines.push('');
  lines.push(ctx.recoveryHint);
  lines.push('');

  return lines.join('\n');
}

export function formatIncidentDashboard(
  incident: Incident,
  items: Array<{ affected: Incident['sessions'][number]; context: RecoveryContext | null }>
): string {
  const detectedAt = new Date(incident.detectedAt);
  const lines = [
    chalk.bold('\n🛟 ASRP Recovery'),
    '',
    `${chalk.yellow('Unexpected interruption detected:')} ${detectedAt.toLocaleString()}`,
    `${chalk.dim('Incident:')} ${incident.id}`,
    `${chalk.dim('Affected work:')} ${items.length} session(s)`,
    '',
  ];

  for (let index = 0; index < items.length; index++) {
    const { affected, context } = items[index];
    const cwd = context?.session.cwd ?? affected.cwd;
    const summary = context?.session.summary ?? affected.summary;
    const sessionId = context?.session.id ?? affected.sessionId;
    const updatedAt = context?.session.updatedAt ?? new Date(affected.updatedAt);
    const inProgress = context?.todos?.todos.filter(todo => todo.status === 'in_progress') ?? [];
    const lastRequest = context?.events?.userMessages.at(-1);
    const lastChange = context?.events?.recentFileChanges.at(-1);

    lines.push(`${chalk.bold(`${index + 1}.`)} ${chalk.cyan(projectFolderName(cwd))}`);
    if (isMeaningfulSummary(summary)) {
      lines.push(`   ${chalk.dim('Task:')} ${summary}`);
    }
    if (inProgress.length > 0) {
      lines.push(`   ${chalk.dim('In progress:')} ${inProgress.map(todo => todo.title).join(', ')}`);
    }
    if (lastRequest) {
      lines.push(`   ${chalk.dim('Last request:')} ${singleLine(lastRequest, 120)}`);
    }
    if (lastChange) {
      lines.push(`   ${chalk.dim('Last change:')} ${lastChange.path} (${lastChange.action})`);
    }
    lines.push(
      `   ${chalk.dim('Last active:')} ${updatedAt.toLocaleString()} (${formatAge(updatedAt)})`,
      `   ${chalk.dim('Recover:')} asrp recover ${sessionId.slice(0, 8)}`,
      ''
    );
  }

  lines.push(
    chalk.dim('Pick a session above, then run the matching command below.'),
    ''
  );
  return lines.join('\n');
}

export function formatCommandHints(options: { incidentId?: string } = {}): string {
  const rows: Array<[string, string]> = [];

  if (options.incidentId) {
    rows.push(
      ['asrp recover <session-id>', 'Generate recovery context to paste into a new session'],
      ['asrp inspect <session-id>', 'Show full details for one session'],
      [`asrp dismiss ${options.incidentId}`, 'Mark this interruption as handled']
    );
  } else {
    rows.push(
      ['asrp recover [session-id]', 'Generate recovery context to paste into a new session'],
      ['asrp inspect <session-id>', 'Show full details for one session']
    );
  }

  rows.push(
    ['asrp list', 'List all known sessions'],
    ['asrp status', 'Scan for interrupted sessions'],
    ['asrp incidents', 'List recorded interruption incidents'],
    ['asrp protection', 'Show automatic protection and watcher status'],
    ['asrp doctor', 'Check your environment is ready to recover'],
    ['asrp --help', 'Show all commands']
  );

  const width = Math.max(...rows.map(([command]) => command.length));
  const lines = [chalk.bold('Commands')];
  for (const [command, description] of rows) {
    lines.push(`  ${chalk.cyan(command.padEnd(width))}  ${chalk.dim(description)}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function formatIncidentList(incidents: Incident[]): string {
  if (incidents.length === 0) return chalk.dim('No interruption incidents recorded.');

  const lines = [chalk.bold(`\n🗂 ASRP Incidents (${incidents.length})\n`)];
  for (const incident of incidents) {
    const state = incident.dismissedAt ? chalk.dim('dismissed') : chalk.yellow('open');
    const projects = incident.sessions.map(session => projectFolderName(session.cwd)).join(', ');
    lines.push(
      `  ${state}  ${chalk.cyan(incident.id)}  ${new Date(incident.detectedAt).toLocaleString()}`,
      `        ${incident.sessions.length} affected: ${projects}`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function singleLine(value: string, maxLength: number): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length > maxLength ? compact.slice(0, maxLength - 3) + '...' : compact;
}

function formatAge(date: Date): string {
  const ms = Date.now() - date.getTime();
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
