import { describe, expect, it } from 'vitest';
import { buildMindkeepPayload } from '../src/bridge/mindkeep.js';
import type { RecoveryContext } from '../src/recovery/context-builder.js';

function makeContext(overrides: Partial<RecoveryContext> = {}): RecoveryContext {
  return {
    session: {
      id: 'abcdef1234567890',
      cwd: 'C:\\work\\my-app',
      summary: 'Wire up auth',
      createdAt: new Date('2026-07-15T00:00:00Z'),
      updatedAt: new Date('2026-07-15T01:30:00Z'),
      status: 'interrupted',
      statusReason: 'stale lock',
    },
    plan: null,
    todos: {
      todos: [
        { id: 't1', title: 'Add JWT middleware', description: null, status: 'in_progress', createdAt: '', updatedAt: '' },
        { id: 't2', title: 'Write auth tests', description: null, status: 'pending', createdAt: '', updatedAt: '' },
      ],
      deps: [],
      stats: { total: 2, done: 0, inProgress: 1, pending: 1, blocked: 0 },
    },
    events: {
      totalEvents: 10,
      timeRange: { first: '', last: '' },
      userMessages: ['start auth', 'add refresh tokens'],
      recentFileChanges: [],
      recentToolCalls: [],
      recentAgents: [],
      agentStats: { total: 0, completed: 0, failed: 0, running: 0 },
      planChanges: 0,
      errors: 0,
      eventCounts: {},
    },
    recoveryHint: '继续上次的工作: "Wire up auth"',
    ...overrides,
  } as RecoveryContext;
}

describe('buildMindkeepPayload', () => {
  it('maps timestamps, turn count and tags the recap as ASRP-sourced', () => {
    const payload = buildMindkeepPayload(makeContext());

    expect(payload.startedAt).toBe('2026-07-15T00:00:00.000Z');
    expect(payload.endedAt).toBe('2026-07-15T01:30:00.000Z');
    expect(payload.turnCount).toBe(2);
    expect(payload.summary).toContain('via ASRP');
    expect(payload.summary).toContain('abcdef12');
    expect(payload.summary).toContain('interrupted');
    expect(payload.facts).toHaveLength(0);
  });

  it('emits todos and last request as facts when requested', () => {
    const payload = buildMindkeepPayload(makeContext(), { emitFacts: true });

    const values = payload.facts.map(f => f.value);
    expect(values.some(v => v.includes('Add JWT middleware'))).toBe(true);
    expect(values.some(v => v.includes('Write auth tests'))).toBe(true);
    expect(values.some(v => v.includes('add refresh tokens'))).toBe(true);
    expect(payload.facts.every(f => f.tags?.includes('asrp'))).toBe(true);
  });

  it('handles missing todos/events gracefully', () => {
    const payload = buildMindkeepPayload(makeContext({ todos: null, events: null }), { emitFacts: true });

    expect(payload.turnCount).toBe(0);
    expect(payload.facts).toHaveLength(0);
  });
});
