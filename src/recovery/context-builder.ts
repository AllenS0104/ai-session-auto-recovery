import type { SessionInfo } from '../scanner.js';
import { parsePlan } from '../parsers/plan.js';
import { parseTodos, type TodosData } from '../parsers/todos.js';
import { parseEvents, type EventSummary } from '../parsers/events.js';
import { detectStatus } from './detector.js';
import { sessionLabel } from '../path-utils.js';

export interface RecoveryContext {
  session: {
    id: string;
    cwd: string;
    summary: string;
    createdAt: Date;
    updatedAt: Date;
    status?: 'active' | 'completed' | 'interrupted' | 'stale';
    statusReason?: string;
  };
  plan: string | null;
  todos: TodosData | null;
  events: EventSummary | null;
  recoveryHint: string;
}

export async function buildRecoveryContext(session: SessionInfo): Promise<RecoveryContext> {
  // Parse all data sources in parallel
  const [plan, todos, events, detection] = await Promise.all([
    parsePlan(session.dir),
    parseTodos(session.dir),
    parseEvents(session.dir),
    detectStatus(session),
  ]);

  // Generate recovery hint
  const recoveryHint = generateHint(session, detection.status, todos, events);

  return {
    session: {
      id: session.id,
      cwd: session.cwd,
      summary: session.summary,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      status: detection.status,
      statusReason: detection.reason,
    },
    plan: plan?.content || null,
    todos,
    events,
    recoveryHint,
  };
}

function generateHint(
  session: SessionInfo,
  status: 'active' | 'completed' | 'interrupted' | 'stale',
  todos: TodosData | null,
  events: EventSummary | null
): string {
  const parts: string[] = [];
  const label = sessionLabel(session.summary, session.cwd);

  if (status === 'active') {
    parts.push(`原会话可能仍在运行: "${label}"`);
    parts.push('如果旧终端仍开着，先避免重复执行同一批改动。');
  } else {
    parts.push(`继续上次的工作: "${label}"`);
  }

  if (todos) {
    const inProgress = todos.todos.filter(t => t.status === 'in_progress');
    if (inProgress.length > 0) {
      parts.push(`上次正在进行: ${inProgress.map(t => t.title).join(', ')}`);
    }

    const pending = todos.todos.filter(t => t.status === 'pending');
    if (pending.length > 0) {
      parts.push(`接下来可以做: ${pending[0].title}`);
    }
  }

  if (events && events.userMessages.length > 0) {
    const lastMsg = events.userMessages[events.userMessages.length - 1];
    parts.push(`最后一条请求: "${lastMsg}"`);
  }

  if (events && events.agentStats.total > 0) {
    const unfinished = events.recentAgents.filter(agent => agent.status !== 'completed');
    if (unfinished.length > 0) {
      const nextAgent = unfinished[0];
      parts.push(`有 ${events.agentStats.total} 个 virtual agents 参与；优先接手: ${nextAgent.agentDisplayName} — ${nextAgent.task}`);
    } else {
      parts.push(`本次工作涉及 ${events.agentStats.total} 个 virtual agents，最近一批已结束，可按 handoff 继续。`);
    }
  }

  return parts.join('\n');
}
