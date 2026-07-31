import { describe, expect, it } from 'vitest';
import { buildWindowsStartupScript } from '../src/autostart.js';

describe('Windows automatic protection launcher', () => {
  it('starts ASRP invisibly with a bounded polling interval', () => {
    const script = buildWindowsStartupScript(
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Users\\me\\asrp\\dist\\index.js',
      2
    );

    expect(script).toContain('WScript.Shell');
    expect(script).toContain('node.exe');
    expect(script).toContain('index.js');
    expect(script).toContain('start --interval 5');
    expect(script).toContain(', 0, False');
  });
});
