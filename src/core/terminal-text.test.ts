import { describe, expect, it } from 'vitest';
import { terminalSafeText } from './terminal-text.ts';

// Built from code points: right-to-left override, zero width space, line separator.
const [RLO, ZWSP, LS] = [0x202e, 0x200b, 0x2028].map((code) => String.fromCodePoint(code));

describe('terminalSafeText', () => {
  it('removes escape sequences, other control and format characters', () => {
    expect(terminalSafeText(`a\u001b[2J\u001b]0;title\u0007b\u009bc${RLO}d${ZWSP}e\u0000f${LS}g`)).toBe(
      'a[2J]0;titlebcdefg',
    );
  });

  it('keeps line breaks and tabs, turning carriage returns into line breaks', () => {
    expect(terminalSafeText('one\r\ntwo\rthree\n\tfour')).toBe('one\ntwo\nthree\n\tfour');
  });

  it('leaves ordinary text, including non-Latin scripts, unchanged', () => {
    expect(terminalSafeText('ENOENT: 台帳 — café')).toBe('ENOENT: 台帳 — café');
  });
});
