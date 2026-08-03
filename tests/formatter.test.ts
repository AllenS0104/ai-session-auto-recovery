import { describe, expect, it } from 'vitest';
import {
  formatCommandHints,
  formatIncidentDashboard,
  formatRecoveryContext,
  formatSessionList,
} from '../src/recovery/formatter.js';
import type { RecoveryContext } from '../src/recovery/context-builder.js';

describe('formatRecoveryContext', () => {
  it('includes virtual agent handoff information', () => {
    const context: RecoveryContext = {
      session: {
        id: 'sess-123',
        cwd: 'C:\\project',
        summary: 'Demo Project',
        createdAt: new Date('2026-04-16T09:00:00Z'),
        updatedAt: new Date('2026-04-16T10:00:00Z'),
      },
      plan: 'Ship the recovery beta.',
      todos: null,
      events: {
        totalEvents: 10,
        timeRange: { first: '2026-04-16T09:00:00Z', last: '2026-04-16T10:00:00Z' },
        userMessages: ['Resume beta launch'],
        recentFileChanges: [],
        recentToolCalls: [],
        recentAgents: [
          {
            toolCallId: 'call-1',
            agentName: 'task',
            agentDisplayName: 'Task Agent',
            status: 'failed',
            task: 'Run failing tests',
            startedAt: '2026-04-16T09:10:00Z',
            finishedAt: '2026-04-16T09:11:00Z',
            totalToolCalls: 1,
            totalTokens: 500,
            durationMs: 60000,
            error: 'Vitest failed',
          },
        ],
        agentStats: {
          total: 1,
          completed: 0,
          failed: 1,
          running: 0,
        },
        planChanges: 1,
        errors: 0,
        eventCounts: {
          'user.message': 1,
          'tool.execution_start': 2,
        },
      },
      recoveryHint: 'Take over the failed Task Agent run.',
    };

    const output = formatRecoveryContext(context);
    expect(output).toContain('### 🤖 Virtual Agents');
    expect(output).toContain('Task Agent');
    expect(output).toContain('Run failing tests');
    expect(output).toContain('Agent failures: 1');
  });

  it('shows the actual session status when provided', () => {
    const context: RecoveryContext = {
      session: {
        id: 'sess-456',
        cwd: 'C:\\project',
        summary: 'Active Project',
        createdAt: new Date('2026-04-16T09:00:00Z'),
        updatedAt: new Date('2026-04-16T10:00:00Z'),
        status: 'active',
        statusReason: 'Process 123 is still running',
      },
      plan: null,
      todos: null,
      events: null,
      recoveryHint: 'Avoid duplicating work.',
    };

    const output = formatRecoveryContext(context);
    expect(output).toContain('(active)');
    expect(output).toContain('Process 123 is still running');
  });
});

describe('formatSessionList', () => {
  const makeItem = (cwd: string) => ({
    session: {
      id: 'abcdef1234567890',
      dir: 'C:\\Users\\me\\.copilot\\session-state\\abcdef12',
      cwd,
      summary: '(no summary)',
      createdAt: new Date(),
      updatedAt: new Date(),
      hasDb: true,
      hasPlan: false,
      hasEvents: true,
      lockFile: null,
      lockPid: null,
    },
    detection: { status: 'interrupted' as const, reason: 'no lock file', confidence: 1 },
  });

  describe('formatIncidentDashboard', () => {
    it('prioritizes the affected task and recovery command', () => {
      const context: RecoveryContext = {
        session: {
          id: 'abcdef1234567890',
          cwd: 'C:\\work\\asrp',
          summary: 'Upgrade recovery flow',
          createdAt: new Date('2026-07-31T01:00:00Z'),
          updatedAt: new Date('2026-07-31T01:30:00Z'),
          status: 'interrupted',
        },
        plan: null,
        todos: {
          todos: [
            {
              id: 'upgrade',
              title: 'Building incident dashboard',
              description: '',
              status: 'in_progress',
              createdAt: '',
              updatedAt: '',
            },
          ],
          deps: [],
          stats: { total: 1, done: 0, inProgress: 1, pending: 0, blocked: 0 },
        },
        events: null,
        recoveryHint: 'Continue the dashboard.',
      };

      const output = formatIncidentDashboard(
        {
          id: 'inc-20260731013000-test',
          detectedAt: '2026-07-31T01:31:00Z',
          cause: 'observed-process-exit',
          dismissedAt: null,
          sessions: [
            {
              sessionId: context.session.id,
              cwd: context.session.cwd,
              summary: context.session.summary,
              updatedAt: context.session.updatedAt.toISOString(),
              lockPid: 123,
            },
          ],
        },
        [{
          affected: {
            sessionId: context.session.id,
            cwd: context.session.cwd,
            summary: context.session.summary,
            updatedAt: context.session.updatedAt.toISOString(),
            lockPid: 123,
          },
          context,
        }]
      );

      expect(output).toContain('Upgrade recovery flow');
      expect(output).toContain('Building incident dashboard');
      expect(output).toContain('asrp recover abcdef12');
    });
  });

  describe('formatCommandHints', () => {
    it('lists the common commands so bare `asrp` is never a dead end', () => {
      const output = formatCommandHints();
      expect(output).toContain('Commands');
      expect(output).toContain('asrp recover');
      expect(output).toContain('asrp list');
      expect(output).toContain('asrp status');
      expect(output).toContain('asrp incidents');
      expect(output).toContain('asrp doctor');
      expect(output).toContain('asrp --help');
    });

    it('includes the dismiss command for an open incident', () => {
      const output = formatCommandHints({ incidentId: 'inc-20260731013000-test' });
      expect(output).toContain('asrp dismiss inc-20260731013000-test');
      expect(output).toContain('asrp inspect <session-id>');
    });
  });

  it('shows the session location under each row', () => {
    const output = formatSessionList([makeItem('C:\\work\\my-app')]);
    expect(output).toContain('my-app');
    expect(output).toContain('C:\\work\\my-app');
  });

  it('shortens very long locations by default', () => {
    const deep = 'C:\\work\\' + Array.from({ length: 12 }, (_, i) => `segment-${i}`).join('\\');
    const output = formatSessionList([makeItem(deep)]);
    expect(output).toContain('...');
    expect(output).not.toContain(deep);
  });

  it('prints full locations and the session dir with --full', () => {
    const deep = 'C:\\work\\' + Array.from({ length: 12 }, (_, i) => `segment-${i}`).join('\\');
    const output = formatSessionList([makeItem(deep)], { full: true });
    expect(output).toContain(deep);
    expect(output).toContain('session:');
  });
});
