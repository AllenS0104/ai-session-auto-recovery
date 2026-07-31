import { describe, it, expect } from 'vitest';
import { runDoctor } from '../src/doctor.js';

describe('runDoctor', () => {
  it('returns a report with the expected checks', async () => {
    const report = await runDoctor();
    const names = report.checks.map(c => c.name);
    expect(names).toContain('Node.js');
    expect(names).toContain('Copilot session dir');
    expect(names).toContain('Recovery artifacts dir');
    expect(names).toContain('Clipboard (--copy)');
    expect(names).toContain('Automatic protection');
    expect(names).toContain('mindkeep bridge');
    expect(typeof report.ok).toBe('boolean');
    // report.ok must be false iff at least one check is a hard failure
    const hasFail = report.checks.some(c => c.level === 'fail');
    expect(report.ok).toBe(!hasFail);
  });

  it('reports a passing Node.js check on a supported runtime', async () => {
    const report = await runDoctor();
    const node = report.checks.find(c => c.name === 'Node.js');
    expect(node?.level).toBe('ok');
  });
});
