import { createReadStream } from 'fs';
import { join } from 'path';
import { createInterface } from 'readline';
import { existsSync } from 'fs';

export interface EventSummary {
  totalEvents: number;
  timeRange: { first: string; last: string };
  userMessages: string[];       // Last N user messages
  recentFileChanges: FileChangeEvent[];
  recentToolCalls: ToolCallEvent[];
  recentAgents: AgentRun[];
  agentStats: {
    total: number;
    completed: number;
    failed: number;
    running: number;
  };
  planChanges: number;
  errors: number;
  eventCounts: Record<string, number>;
}

interface FileChangeEvent {
  path: string;
  action: string;
  timestamp: string;
}

interface ToolCallEvent {
  tool: string;
  description: string;
  timestamp: string;
}

export interface AgentRun {
  toolCallId: string;
  agentName: string;
  agentDisplayName: string;
  status: 'running' | 'completed' | 'failed';
  task: string;
  startedAt: string;
  finishedAt?: string;
  model?: string;
  totalToolCalls?: number;
  totalTokens?: number;
  durationMs?: number;
  error?: string;
}

interface ToolRequestMeta {
  name: string;
  intentionSummary?: string;
  description?: string;
  prompt?: string;
  agentType?: string;
}

export async function parseEvents(
  sessionDir: string,
  opts: { maxUserMessages?: number; maxToolCalls?: number } = {}
): Promise<EventSummary | null> {
  const eventsPath = join(sessionDir, 'events.jsonl');
  if (!existsSync(eventsPath)) return null;

  const maxUserMessages = opts.maxUserMessages || 5;
  const maxToolCalls = opts.maxToolCalls || 10;

  const result: EventSummary = {
    totalEvents: 0,
    timeRange: { first: '', last: '' },
    userMessages: [],
    recentFileChanges: [],
    recentToolCalls: [],
    recentAgents: [],
    agentStats: {
      total: 0,
      completed: 0,
      failed: 0,
      running: 0,
    },
    planChanges: 0,
    errors: 0,
    eventCounts: {},
  };

  // Use a ring buffer approach for recent items
  const allUserMessages: string[] = [];
  const allToolCalls: ToolCallEvent[] = [];
  const allFileChanges: FileChangeEvent[] = [];
  const toolRequestMeta = new Map<string, ToolRequestMeta>();
  const agentRuns = new Map<string, AgentRun>();

  return new Promise((resolve) => {
    const rl = createInterface({
      input: createReadStream(eventsPath, { encoding: 'utf-8' }),
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      try {
        const event = JSON.parse(line);
        result.totalEvents++;

        const ts = event.timestamp || '';
        if (!result.timeRange.first) result.timeRange.first = ts;
        result.timeRange.last = ts;

        const type = event.type || 'unknown';
        result.eventCounts[type] = (result.eventCounts[type] || 0) + 1;

        if (type === 'assistant.message') {
          const requests = event.data?.toolRequests;
          if (Array.isArray(requests)) {
            for (const request of requests) {
              const args = toRecord(request?.arguments);
              const toolCallId = request?.toolCallId;
              if (!toolCallId) continue;

              toolRequestMeta.set(toolCallId, {
                name: request?.name || 'unknown',
                intentionSummary: request?.intentionSummary,
                description: readString(args.description),
                prompt: readString(args.prompt),
                agentType: readString(args.agent_type),
              });
            }
          }
        }

        // Extract user messages
        if (type === 'user.message') {
          const content = extractText(event.data?.content) || extractText(event.data?.message);
          if (content) {
            allUserMessages.push(truncate(content, 200));
          }
        }

        // Extract tool calls with descriptions
        if (type === 'tool.execution_start') {
          const toolName = event.data?.toolName || 'unknown';
          const args = toRecord(event.data?.arguments);
          const desc = readString(args.description) || readString(args.command) || extractText(event.data?.input) || '';
          allToolCalls.push({
            tool: toolName,
            description: truncate(desc, 150),
            timestamp: ts,
          });
        }

        // Extract file changes (edit/create tools)
        if (type === 'tool.execution_start') {
          const toolName = event.data?.toolName || '';
          if (toolName === 'edit' || toolName === 'create') {
            const args = toRecord(event.data?.arguments);
            const path = readString(args.path) || readString(args.filePath) || readString(args.file_path) || '';
            allFileChanges.push({
              path,
              action: toolName === 'create' ? 'created' : 'edited',
              timestamp: ts,
            });
          }
        }

        if (type === 'subagent.started') {
          const data = event.data || {};
          const toolCallId = data.toolCallId || event.parentId || `agent-${result.totalEvents}`;
          const meta = toolRequestMeta.get(toolCallId);

          agentRuns.set(toolCallId, {
            toolCallId,
            agentName: data.agentName || meta?.agentType || 'unknown',
            agentDisplayName: data.agentDisplayName || prettifyAgentName(data.agentName || meta?.agentType || 'Agent'),
            status: 'running',
            task: deriveAgentTask(meta, data.agentDescription),
            startedAt: ts,
            model: data.model,
          });
        }

        if (type === 'subagent.completed' || type === 'subagent.failed') {
          const data = event.data || {};
          const toolCallId = data.toolCallId || event.parentId || `agent-${result.totalEvents}`;
          const meta = toolRequestMeta.get(toolCallId);
          const existing = agentRuns.get(toolCallId);

          agentRuns.set(toolCallId, {
            toolCallId,
            agentName: existing?.agentName || data.agentName || meta?.agentType || 'unknown',
            agentDisplayName:
              existing?.agentDisplayName ||
              data.agentDisplayName ||
              prettifyAgentName(data.agentName || meta?.agentType || 'Agent'),
            status: type === 'subagent.completed' ? 'completed' : 'failed',
            task: existing?.task || deriveAgentTask(meta, data.agentDescription),
            startedAt: existing?.startedAt || ts,
            finishedAt: ts,
            model: data.model || existing?.model,
            totalToolCalls: data.totalToolCalls,
            totalTokens: data.totalTokens,
            durationMs: data.durationMs,
            error: data.error ? truncate(data.error, 180) : undefined,
          });
        }

        // Count plan changes and errors
        if (type === 'session.plan_changed') result.planChanges++;
        if (type === 'session.error') result.errors++;

      } catch {
        // Skip malformed lines
      }
    });

    rl.on('close', () => {
      // Keep only the last N items
      result.userMessages = allUserMessages.slice(-maxUserMessages);
      result.recentToolCalls = allToolCalls.slice(-maxToolCalls);
      result.recentFileChanges = deduplicateFileChanges(allFileChanges.slice(-20));
      const allAgents = Array.from(agentRuns.values());
      result.recentAgents = allAgents
        .sort((a, b) => {
          const aTime = Date.parse(a.finishedAt || a.startedAt || '');
          const bTime = Date.parse(b.finishedAt || b.startedAt || '');
          return bTime - aTime;
        })
        .slice(0, 12);
      result.agentStats = {
        total: agentRuns.size,
        completed: allAgents.filter(a => a.status === 'completed').length,
        failed: allAgents.filter(a => a.status === 'failed').length,
        running: allAgents.filter(a => a.status === 'running').length,
      };
      resolve(result);
    });

    rl.on('error', () => {
      resolve(result.totalEvents > 0 ? result : null);
    });
  });
}

function truncate(s: string, max: number): string {
  // Remove newlines for display
  const clean = s.replace(/\n/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '...' : clean;
}

function deduplicateFileChanges(changes: FileChangeEvent[]): FileChangeEvent[] {
  const seen = new Map<string, FileChangeEvent>();
  for (const c of changes) {
    if (seen.has(c.path)) {
      seen.delete(c.path);
    }
    seen.set(c.path, c); // Last action wins, and keep newest order
  }
  return Array.from(seen.values());
}

function deriveAgentTask(meta: ToolRequestMeta | undefined, fallbackDescription?: string): string {
  const task = meta?.description || meta?.intentionSummary || meta?.prompt || fallbackDescription || 'No task summary captured';
  return truncate(task, 220);
}

function prettifyAgentName(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function toRecord(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    } catch {
      return { command: value, description: value };
    }
  }
  return typeof value === 'object' ? value as Record<string, unknown> : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function extractText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map(item => extractText(item))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      extractText(record.text) ||
      extractText(record.content) ||
      extractText(record.message) ||
      extractText(record.value)
    ).trim();
  }
  return '';
}
