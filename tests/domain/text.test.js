import { expect, it } from 'vitest';
import { printable } from '../../src/domain/text.js';

it('strips C0, DEL and C1 control characters and keeps everything else', () => {
  expect(printable('a\u0000b\u001fc\nd\te\u007ff\u0080g\u009fh')).toBe('abcdefgh');
  expect(printable('\u001b[31mred\u001b[0m')).toBe('[31mred[0m');
  expect(printable('Plaza Ñ ¡ \u00a0 \u00a1 ok')).toBe('Plaza Ñ ¡ \u00a0 \u00a1 ok');
});
