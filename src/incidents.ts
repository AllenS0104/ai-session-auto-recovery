import { homedir } from 'os';
import { dirname, join } from 'path';
import { mkdir } from 'fs/promises';
import type { DetectionResult } from './recovery/detector.js';
import type { SessionInfo } from './scanner.js';

const DISCOVERY_WINDOW_MS = 30 * 60 * 1000;

export interface IncidentSession {
  sessionId: string;
  cwd: string;
  summary: string;
  updatedAt: string;
  lockPid: number | null;
}

export interface Incident {
  id: string;
  detectedAt: string;
  cause: 'observed-process-exit' | 'discovered-interruption';
  dismissedAt: string | null;
  sessions: IncidentSession[];
}

export interface IncidentScanItem {
  session: SessionInfo;
  detection: DetectionResult;
}

interface IncidentStoreOptions {
  stateFile?: string;
  now?: Date;
}

interface ObservationRow {
  status: DetectionResult['status'];
}

interface IncidentRow {
  id: string;
  detected_at: string;
  cause: Incident['cause'];
  dismissed_at: string | null;
}

interface IncidentSessionRow {
  session_id: string;
  cwd: string;
  summary: string;
  updated_at: string;
  lock_pid: number | null;
}

export async function observeIncidentScan(
  items: IncidentScanItem[],
  options: IncidentStoreOptions & { discoverUntracked?: boolean } = {}
): Promise<Incident | null> {
  const now = options.now ?? new Date();
  const db = await openStore(options.stateFile ?? defaultStateFile());
  try {
    const transaction = db.transaction(() => {
      const observedTransitions: IncidentScanItem[] = [];
      const untracked: IncidentScanItem[] = [];
      const getObservation = db.prepare(
        'SELECT status FROM observations WHERE session_id = ?'
      );
      const isRecorded = db.prepare(
        'SELECT 1 FROM recorded_interruptions WHERE fingerprint = ?'
      );
      const upsertObservation = db.prepare(`
        INSERT INTO observations (session_id, status, updated_at, lock_pid, observed_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          status = excluded.status,
          updated_at = excluded.updated_at,
          lock_pid = excluded.lock_pid,
          observed_at = excluded.observed_at
      `);

      for (const item of items) {
        const { session, detection } = item;
        const previous = getObservation.get(session.id) as ObservationRow | undefined;
        const fingerprint = interruptionFingerprint(item);

        if (detection.status === 'interrupted' && !isRecorded.get(fingerprint)) {
          if (previous?.status === 'active') {
            observedTransitions.push(item);
          } else {
            untracked.push(item);
          }
        }

        upsertObservation.run(
          session.id,
          detection.status,
          session.updatedAt.toISOString(),
          session.lockPid,
          now.toISOString()
        );
      }

      let candidates = observedTransitions;
      let cause: Incident['cause'] = 'observed-process-exit';
      if (candidates.length === 0 && options.discoverUntracked && untracked.length > 0) {
        candidates = selectLatestInterruptionCohort(untracked);
        cause = 'discovered-interruption';
      }
      if (candidates.length === 0) return null;

      const incident: Incident = {
        id: createIncidentId(now),
        detectedAt: now.toISOString(),
        cause,
        dismissedAt: null,
        sessions: candidates.map(({ session }) => ({
          sessionId: session.id,
          cwd: session.cwd,
          summary: session.summary,
          updatedAt: session.updatedAt.toISOString(),
          lockPid: session.lockPid,
        })),
      };

      db.prepare(
        'INSERT INTO incidents (id, detected_at, cause, dismissed_at) VALUES (?, ?, ?, NULL)'
      ).run(incident.id, incident.detectedAt, incident.cause);
      const insertSession = db.prepare(`
        INSERT INTO incident_sessions
          (incident_id, ordinal, session_id, cwd, summary, updated_at, lock_pid)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (let index = 0; index < incident.sessions.length; index++) {
        const session = incident.sessions[index];
        insertSession.run(
          incident.id,
          index,
          session.sessionId,
          session.cwd,
          session.summary,
          session.updatedAt,
          session.lockPid
        );
      }

      const recordInterruption = db.prepare(`
        INSERT OR IGNORE INTO recorded_interruptions (fingerprint, incident_id)
        VALUES (?, ?)
      `);
      for (const item of candidates) {
        recordInterruption.run(interruptionFingerprint(item), incident.id);
      }
      if (cause === 'discovered-interruption') {
        for (const item of untracked) {
          recordInterruption.run(interruptionFingerprint(item), `baseline:${incident.id}`);
        }
      }

      return incident;
    });
    return transaction.immediate();
  } finally {
    db.close();
  }
}

export async function listIncidents(options: IncidentStoreOptions = {}): Promise<Incident[]> {
  const db = await openStore(options.stateFile ?? defaultStateFile());
  try {
    const incidents = db.prepare(
      'SELECT id, detected_at, cause, dismissed_at FROM incidents ORDER BY detected_at DESC'
    ).all() as IncidentRow[];
    const getSessions = db.prepare(`
      SELECT session_id, cwd, summary, updated_at, lock_pid
      FROM incident_sessions
      WHERE incident_id = ?
      ORDER BY ordinal
    `);

    return incidents.map(row => ({
      id: row.id,
      detectedAt: row.detected_at,
      cause: row.cause,
      dismissedAt: row.dismissed_at,
      sessions: (getSessions.all(row.id) as IncidentSessionRow[]).map(session => ({
        sessionId: session.session_id,
        cwd: session.cwd,
        summary: session.summary,
        updatedAt: session.updated_at,
        lockPid: session.lock_pid,
      })),
    }));
  } finally {
    db.close();
  }
}

export async function getLatestOpenIncident(
  options: IncidentStoreOptions = {}
): Promise<Incident | null> {
  const incidents = await listIncidents(options);
  return incidents.find(incident => !incident.dismissedAt) ?? null;
}

export async function dismissIncident(
  incidentId?: string,
  options: IncidentStoreOptions = {}
): Promise<Incident | null> {
  const db = await openStore(options.stateFile ?? defaultStateFile());
  try {
    const transaction = db.transaction(() => {
      const row = incidentId
        ? db.prepare(`
            SELECT id, detected_at, cause, dismissed_at
            FROM incidents
            WHERE id = ? OR id LIKE ?
            ORDER BY detected_at DESC
            LIMIT 1
          `).get(incidentId, `${incidentId}%`) as IncidentRow | undefined
        : db.prepare(`
            SELECT id, detected_at, cause, dismissed_at
            FROM incidents
            WHERE dismissed_at IS NULL
            ORDER BY detected_at DESC
            LIMIT 1
          `).get() as IncidentRow | undefined;

      if (!row) return null;
      const dismissedAt = (options.now ?? new Date()).toISOString();
      db.prepare('UPDATE incidents SET dismissed_at = ? WHERE id = ?').run(dismissedAt, row.id);
      const sessions = db.prepare(`
        SELECT session_id, cwd, summary, updated_at, lock_pid
        FROM incident_sessions
        WHERE incident_id = ?
        ORDER BY ordinal
      `).all(row.id) as IncidentSessionRow[];

      return {
        id: row.id,
        detectedAt: row.detected_at,
        cause: row.cause,
        dismissedAt,
        sessions: sessions.map(session => ({
          sessionId: session.session_id,
          cwd: session.cwd,
          summary: session.summary,
          updatedAt: session.updated_at,
          lockPid: session.lock_pid,
        })),
      } satisfies Incident;
    });
    return transaction.immediate();
  } finally {
    db.close();
  }
}

function selectLatestInterruptionCohort(items: IncidentScanItem[]): IncidentScanItem[] {
  const sorted = [...items].sort(
    (a, b) => b.session.updatedAt.getTime() - a.session.updatedAt.getTime()
  );
  const latest = sorted[0].session.updatedAt.getTime();
  return sorted.filter(item => latest - item.session.updatedAt.getTime() <= DISCOVERY_WINDOW_MS);
}

function interruptionFingerprint({ session }: IncidentScanItem): string {
  return `${session.id}:${session.updatedAt.toISOString()}:${session.lockPid ?? 'none'}`;
}

function createIncidentId(now: Date): string {
  const timestamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `inc-${timestamp}-${suffix}`;
}

function defaultStateFile(): string {
  return join(homedir(), '.asrp', 'incidents.db');
}

async function openStore(stateFile: string) {
  await mkdir(dirname(stateFile), { recursive: true });
  const Database = (await import('better-sqlite3')).default;
  const db = new Database(stateFile);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS observations (
      session_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      lock_pid INTEGER,
      observed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recorded_interruptions (
      fingerprint TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      detected_at TEXT NOT NULL,
      cause TEXT NOT NULL,
      dismissed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS incident_sessions (
      incident_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      summary TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      lock_pid INTEGER,
      PRIMARY KEY (incident_id, ordinal)
    );
    CREATE INDEX IF NOT EXISTS incidents_detected_at_idx
      ON incidents (detected_at DESC);
  `);
  return db;
}
