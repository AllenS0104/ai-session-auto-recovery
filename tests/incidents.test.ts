import { describe, expect, it } from 'vitest';
import { join } from 'path';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import {
  dismissIncident,
  getLatestOpenIncident,
  listIncidents,
  observeIncidentScan,
  type IncidentScanItem,
} from '../src/incidents.js';

function scanItem(
  id: string,
  status: IncidentScanItem['detection']['status'],
  updatedAt: string,
  lockPid = 1234
): IncidentScanItem {
  return {
    session: {
      id,
      dir: `C:\\sessions\\${id}`,
      cwd: `C:\\work\\${id}`,
      summary: `Task ${id}`,
      createdAt: new Date('2026-07-31T00:00:00Z'),
      updatedAt: new Date(updatedAt),
      hasDb: true,
      hasPlan: true,
      hasEvents: true,
      lockFile: `inuse.${lockPid}.lock`,
      lockPid,
    },
    detection: {
      status,
      pid: lockPid,
      lastActivity: new Date(updatedAt),
      reason: status,
    },
  };
}

describe('incident tracking', () => {
  it('groups sessions that transition from active to interrupted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asrp-incidents-'));
    const stateFile = join(dir, 'incidents.db');

    await observeIncidentScan(
      [
        scanItem('alpha', 'active', '2026-07-31T01:00:00Z'),
        scanItem('beta', 'active', '2026-07-31T01:00:00Z'),
      ],
      { stateFile, now: new Date('2026-07-31T01:01:00Z') }
    );
    const incident = await observeIncidentScan(
      [
        scanItem('alpha', 'interrupted', '2026-07-31T01:00:30Z'),
        scanItem('beta', 'interrupted', '2026-07-31T01:00:45Z'),
      ],
      { stateFile, now: new Date('2026-07-31T01:02:00Z') }
    );

    expect(incident?.cause).toBe('observed-process-exit');
    expect(incident?.sessions.map(session => session.sessionId)).toEqual(['alpha', 'beta']);
    expect(await observeIncidentScan(
      [scanItem('alpha', 'interrupted', '2026-07-31T01:00:30Z')],
      { stateFile, now: new Date('2026-07-31T01:03:00Z') }
    )).toBeNull();
  });

  it('discovers only the latest interruption cohort on demand', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asrp-incidents-'));
    const stateFile = join(dir, 'incidents.db');
    const incident = await observeIncidentScan(
      [
        scanItem('old', 'interrupted', '2026-07-30T20:00:00Z'),
        scanItem('latest-a', 'interrupted', '2026-07-31T01:00:00Z'),
        scanItem('latest-b', 'interrupted', '2026-07-31T00:45:00Z'),
      ],
      {
        stateFile,
        now: new Date('2026-07-31T01:05:00Z'),
        discoverUntracked: true,
      }
    );

    expect(incident?.cause).toBe('discovered-interruption');
    expect(incident?.sessions.map(session => session.sessionId)).toEqual(['latest-a', 'latest-b']);
    expect(await observeIncidentScan(
      [
        scanItem('old', 'interrupted', '2026-07-30T20:00:00Z'),
        scanItem('latest-a', 'interrupted', '2026-07-31T01:00:00Z'),
      ],
      {
        stateFile,
        now: new Date('2026-07-31T01:06:00Z'),
        discoverUntracked: true,
      }
    )).toBeNull();
  });

  it('dismisses the latest open incident without deleting history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asrp-incidents-'));
    const stateFile = join(dir, 'incidents.db');
    await observeIncidentScan(
      [scanItem('alpha', 'interrupted', '2026-07-31T01:00:00Z')],
      {
        stateFile,
        now: new Date('2026-07-31T01:05:00Z'),
        discoverUntracked: true,
      }
    );

    const dismissed = await dismissIncident(undefined, {
      stateFile,
      now: new Date('2026-07-31T01:10:00Z'),
    });
    expect(dismissed?.dismissedAt).toBe('2026-07-31T01:10:00.000Z');
    expect(await getLatestOpenIncident({ stateFile })).toBeNull();
    expect(await listIncidents({ stateFile })).toHaveLength(1);
  });

  it('preserves dismissals during concurrent state updates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'asrp-incidents-'));
    const stateFile = join(dir, 'incidents.db');
    await observeIncidentScan(
      [scanItem('alpha', 'interrupted', '2026-07-31T01:00:00Z')],
      {
        stateFile,
        now: new Date('2026-07-31T01:05:00Z'),
        discoverUntracked: true,
      }
    );

    await Promise.all([
      dismissIncident(undefined, {
        stateFile,
        now: new Date('2026-07-31T01:10:00Z'),
      }),
      observeIncidentScan(
        [scanItem('beta', 'active', '2026-07-31T01:09:00Z')],
        { stateFile, now: new Date('2026-07-31T01:10:00Z') }
      ),
    ]);

    expect(await getLatestOpenIncident({ stateFile })).toBeNull();
  });
});
