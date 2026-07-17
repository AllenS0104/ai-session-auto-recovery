import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { parseEvents } from '../src/parsers/events.js';

describe('parseEvents', () => {
  let testDir = '';

  afterEach(async () => {
    if (testDir) {
      await rm(testDir, { recursive: true, force: true });
      testDir = '';
    }
  });

  it('extracts virtual agent lifecycle and task summaries', async () => {
    testDir = await mkdtemp(join(tmpdir(), 'asrp-events-'));
    const eventsPath = join(testDir, 'events.jsonl');

    const lines = [
      {
        type: 'assistant.message',
        timestamp: '2026-04-16T09:00:00Z',
        data: {
          toolRequests: [
            {
              toolCallId: 'call-1',
              name: 'task',
              arguments: {
                description: 'Investigate auth regression',
                prompt: 'Find the root cause of the login failure',
                agent_type: 'general-purpose',
              },
              intentionSummary: 'Investigating auth regression',
            },
          ],
        },
      },
      {
        type: 'subagent.started',
        timestamp: '2026-04-16T09:00:01Z',
        data: {
          toolCallId: 'call-1',
          agentName: 'general-purpose',
          agentDisplayName: 'General Purpose Agent',
        },
      },
      {
        type: 'subagent.completed',
        timestamp: '2026-04-16T09:00:08Z',
        data: {
          toolCallId: 'call-1',
          agentName: 'general-purpose',
          agentDisplayName: 'General Purpose Agent',
          totalToolCalls: 3,
          totalTokens: 1200,
          durationMs: 7000,
        },
      },
      {
        type: 'assistant.message',
        timestamp: '2026-04-16T09:01:00Z',
        data: {
          toolRequests: [
            {
              toolCallId: 'call-2',
              name: 'task',
              arguments: {
                description: 'Run failing tests',
                agent_type: 'task',
              },
              intentionSummary: 'Running tests',
            },
          ],
        },
      },
      {
        type: 'subagent.started',
        timestamp: '2026-04-16T09:01:01Z',
        data: {
          toolCallId: 'call-2',
          agentName: 'task',
          agentDisplayName: 'Task Agent',
        },
      },
      {
        type: 'subagent.failed',
        timestamp: '2026-04-16T09:01:09Z',
        data: {
          toolCallId: 'call-2',
          agentName: 'task',
          agentDisplayName: 'Task Agent',
          error: 'Vitest found 3 failures in auth.spec.ts',
          totalToolCalls: 1,
          totalTokens: 450,
          durationMs: 8000,
        },
      },
      {
        type: 'user.message',
        timestamp: '2026-04-16T09:02:00Z',
        data: {
          content: 'Please resume the auth work.',
        },
      },
    ];

    await writeFile(eventsPath, lines.map(line => JSON.stringify(line)).join('\n'), 'utf-8');

    const parsed = await parseEvents(testDir);
    expect(parsed).not.toBeNull();
    expect(parsed?.agentStats.total).toBe(2);
    expect(parsed?.agentStats.completed).toBe(1);
    expect(parsed?.agentStats.failed).toBe(1);
    expect(parsed?.recentAgents[0]?.task || parsed?.recentAgents[1]?.task).toContain('Run failing tests');
    expect(parsed?.recentAgents.some(agent => agent.status === 'failed')).toBe(true);
    expect(parsed?.userMessages[0]).toContain('resume the auth work');
  });

  it('handles stringified tool arguments and structured user content', async () => {
    testDir = await mkdtemp(join(tmpdir(), 'asrp-events-'));
    const eventsPath = join(testDir, 'events.jsonl');

    const lines = [
      {
        type: 'assistant.message',
        timestamp: '2026-04-16T09:00:00Z',
        data: {
          toolRequests: [
            {
              toolCallId: 'call-json',
              name: 'task',
              arguments: JSON.stringify({
                description: 'Investigate recovery edge cases',
                prompt: 'Normalize Windows cwd matching',
                agent_type: 'general-purpose',
              }),
            },
          ],
        },
      },
      {
        type: 'subagent.started',
        timestamp: '2026-04-16T09:00:01Z',
        data: {
          toolCallId: 'call-json',
          agentName: 'general-purpose',
        },
      },
      {
        type: 'user.message',
        timestamp: '2026-04-16T09:02:00Z',
        data: {
          content: [{ text: 'Resume' }, { text: 'the recovery work' }],
        },
      },
    ];

    await writeFile(eventsPath, lines.map(line => JSON.stringify(line)).join('\n'), 'utf-8');

    const parsed = await parseEvents(testDir);
    expect(parsed?.recentAgents[0]?.task).toContain('Investigate recovery edge cases');
    expect(parsed?.userMessages[0]).toBe('Resume the recovery work');
    expect(parsed?.agentStats.total).toBe(1);
  });
});
