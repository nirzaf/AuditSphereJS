import { describe, expect, it } from 'vitest';
import { qrCode } from './qr-code';

/** The squares row by row, as ones and zeros. */
function squares(text: string): { size: number; rows: string[] } {
  const { size, path } = qrCode(text)!, dark = new Set([...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(found => `${found[1]} ${found[2]}`));
  return { size, rows: Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => Number(dark.has(`${x} ${y}`))).join('')) };
}
const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');

// The expected squares come from Project Nayuki's qrcodegen 1.8.0 with the same level and mask.
describe('QR code', () => {
  it('draws the squares of the reference implementation', () => {
    expect(squares('AuditSphere')).toEqual({ size: 21, rows: ['111111100101101111111', '100000100111001000001', '101110101101101011101',
      '101110100101001011101', '101110100010101011101', '100000100000101000001', '111111101010101111111', '000000001101100000000',
      '111011111111011000100', '011010011010011110001', '101110110000101111111', '100001011010000100000', '000100110010100010001',
      '000000001011000010010', '111111101001011110111', '100000101011100010001', '101110101101010010000', '101110100111010001110',
      '101110101010100111101', '100000101100000100010', '111111101011100111011'] });
  });

  it.each([
    ['A'.repeat(17), 21, '0339c03262051fb972e93219ba8db741843edb99ad700c3067acd871906bf232'],
    ['', 45, '968248ac56c3cbeb88ccb319e834fdb31e517efa63cb525cb001fbe64c20a54e'],
    ['é'.repeat(200), 81, 'b8b0b296e5be695c1d0d7067042ad3f0346ff971c18e37b268e66af82933f9d3'],
  ])('draws longer texts in several blocks (%#)', async (more, size, expected) => {
    const uri = 'otpauth://totp/AuditSphere%20client%20portal%3Anoor%40gulf.example?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&issuer=AuditSphere%20client%20portal';
    const code = squares(size === 21 ? more : uri + more);
    expect([code.size, await digest(code.rows.join(''))]).toEqual([size, expected]);
  });

  it('draws nothing that is too long for a screen', () => {
    expect(qrCode('A'.repeat(858))!.size).toBe(97);
    expect(qrCode('A'.repeat(859))).toBeNull();
  });
});
