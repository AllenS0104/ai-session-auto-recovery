import { spawn, spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { homedir, platform } from 'os';
import { join } from 'path';
import type { RecoveryContext } from '../recovery/context-builder.js';

export interface MindkeepFact {
  value: string;
  tags?: string[];
}

export interface MindkeepPayload {
  summary: string;
  startedAt: string;
  endedAt: string;
  turnCount: number;
  facts: MindkeepFact[];
}

export interface MindkeepPushOptions {
  /** Also emit in-progress / next todos and the last request as facts. */
  emitFacts?: boolean;
}

export interface MindkeepResult {
  ok: boolean;
  sessionRowId?: number;
  projectId?: string;
  factsWritten?: number;
  error?: string;
}

/** A row in a mindkeep-import-compatible JSON dump (facts table). */
export interface MindkeepDumpFact {
  key: string;
  value: string;
  tags: string;
  created_at: string;
  updated_at: string;
}

/** A row in a mindkeep-import-compatible JSON dump (sessions table). */
export interface MindkeepDumpSession {
  session_id: string;
  summary: string;
  started_at: string;
  ended_at: string;
  files_touched: string;
  refs: string;
  created_at: string;
}

/** A minimal mindkeep-import-compatible dump: `mindkeep import <file> --merge`. */
export interface MindkeepDump {
  facts: MindkeepDumpFact[];
  sessions: MindkeepDumpSession[];
}

export interface MindkeepImportResult {
  ok: boolean;
  message?: string;
  error?: string;
}

const isWindows = platform() === 'win32';

/**
 * Locate the Python interpreter that has `mindkeep` importable.
 * mindkeep is typically installed via pipx into an isolated venv, so the
 * system `python` cannot import it. Resolution order:
 *   1. MINDKEEP_PYTHON env override
 *   2. pipx venv (queried via `pipx environment`)
 *   3. Common pipx venv fallback paths
 */
export function resolveMindkeepPython(): string | null {
  const candidates: string[] = [];

  const override = process.env.MINDKEEP_PYTHON;
  if (override) candidates.push(override);

  const venvPython = (root: string) =>
    isWindows ? join(root, 'mindkeep', 'Scripts', 'python.exe') : join(root, 'mindkeep', 'bin', 'python');

  try {
    const res = spawnSync('pipx', ['environment', '--value', 'PIPX_LOCAL_VENVS'], {
      encoding: 'utf-8',
      shell: isWindows,
    });
    const root = res.stdout?.trim();
    if (res.status === 0 && root) {
      candidates.push(venvPython(root));
    }
  } catch {
    // pipx not available — fall through to fallbacks
  }

  candidates.push(venvPython(join(homedir(), 'pipx', 'venvs')));
  candidates.push(venvPython(join(homedir(), '.local', 'pipx', 'venvs')));

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/** True if a mindkeep-capable Python interpreter is available. */
export function isMindkeepAvailable(): boolean {
  const python = resolveMindkeepPython();
  if (!python) return false;
  const res = spawnSync(python, ['-c', 'import mindkeep'], { encoding: 'utf-8' });
  return res.status === 0;
}

/** Build the mindkeep write payload from an ASRP recovery context (pure). */
export function buildMindkeepPayload(context: RecoveryContext, options: MindkeepPushOptions = {}): MindkeepPayload {
  const { session, recoveryHint, todos, events } = context;
  const shortId = session.id.slice(0, 8);

  const summary = `${recoveryHint}\n\n[via ASRP · session ${shortId} · status ${session.status ?? 'unknown'}]`;

  const facts: MindkeepFact[] = [];
  if (options.emitFacts) {
    const inProgress = todos?.todos.filter(t => t.status === 'in_progress') ?? [];
    for (const todo of inProgress) {
      facts.push({ value: `进行中(中断时): ${todo.title}`, tags: ['todo', 'asrp'] });
    }
    const pending = todos?.todos.filter(t => t.status === 'pending') ?? [];
    if (pending.length > 0) {
      facts.push({ value: `下一步待办: ${pending[0].title}`, tags: ['todo', 'asrp'] });
    }
    const lastMsg = events?.userMessages[events.userMessages.length - 1];
    if (lastMsg) {
      facts.push({ value: `最后一条请求: ${lastMsg}`, tags: ['request', 'asrp'] });
    }
  }

  return {
    summary,
    startedAt: session.createdAt.toISOString(),
    endedAt: session.updatedAt.toISOString(),
    turnCount: events?.userMessages.length ?? 0,
    facts,
  };
}

const WRITE_SCRIPT = `
import sys, json
from mindkeep import MemoryStore
payload = json.load(sys.stdin)
store = MemoryStore.open()
try:
    sid = store.add_session_summary(
        payload["summary"],
        payload["startedAt"],
        payload["endedAt"],
        int(payload.get("turnCount", 0)),
    )
    written = 0
    for fact in payload.get("facts", []):
        try:
            store.add_fact(fact["value"], tags=fact.get("tags") or None)
            written += 1
        except Exception:
            pass
    pid = getattr(store.project_id, "id", store.project_id)
    print(json.dumps({"ok": True, "sessionRowId": sid, "projectId": str(pid), "factsWritten": written}))
finally:
    store.close()
`;

/**
 * Push an ASRP recovery context into mindkeep as a session recap (+ optional
 * facts). The write runs with cwd set to the session's ORIGINAL cwd so that
 * mindkeep resolves the correct per-project memory store.
 */
export function pushRecoveryToMindkeep(
  context: RecoveryContext,
  options: MindkeepPushOptions = {}
): Promise<MindkeepResult> {
  return new Promise(resolve => {
    const python = resolveMindkeepPython();
    if (!python) {
      resolve({ ok: false, error: 'mindkeep Python interpreter not found (is mindkeep installed via pipx?)' });
      return;
    }

    const payload = buildMindkeepPayload(context, options);

    const child = spawn(python, ['-c', WRITE_SCRIPT], {
      cwd: context.session.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => (stdout += d.toString()));
    child.stderr.on('data', d => (stderr += d.toString()));

    child.on('error', err => resolve({ ok: false, error: err.message }));
    child.on('close', code => {
      if (code !== 0) {
        resolve({ ok: false, error: stderr.trim() || `mindkeep write exited with code ${code}` });
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve({
          ok: true,
          sessionRowId: parsed.sessionRowId,
          projectId: parsed.projectId,
          factsWritten: parsed.factsWritten,
        });
      } catch {
        resolve({ ok: false, error: `could not parse mindkeep output: ${stdout.trim()}` });
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}
