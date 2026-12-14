import { describe, expect, it } from 'vitest';
import { stringWidth } from '../ansi';
import { actionReview, reviewLines } from './ActionReview';

describe('agent review', () => {
  it('distinguishes existing and proposed text and escapes terminal controls', () => {
    const review = actionReview('edit_file', { old_text: 'old', new_text: '界'.repeat(30) + '\x1b[2J\u202e' });
    const lines = reviewLines(review.rows, 40);
    expect(lines[0].text).toBe('  − old');
    expect(lines[1].text).toContain('+ 界');
    expect(lines[2].text).toContain('↳');
    expect(lines.every(row => stringWidth(row.text) <= 40)).toBe(true);
    expect(lines.some(row => row.text.includes('\\x1b[2J'))).toBe(true);
    expect(lines.some(row => row.text.includes('\\u202e'))).toBe(true);
  });

  it('marks shortened writes and empty replacements', () => {
    const write = actionReview('write_file', { content: 'one\ntwo\nthree\nfour\nfive' }, true);
    expect(write.label).toContain('Trust');
    expect(write.rows[0].text).toContain('Replaces all');
    expect(write.rows.at(-1)?.text).toContain('shortened');
    expect(actionReview('edit_file', {old_text:'x', new_text:''}).rows.at(-1)?.text).toContain('empty');
  });

  it('does not expose argument contents for other tools', () => {
    expect(actionReview('remote__write_file', {content:'private'}).rows).toEqual([]);
    expect(actionReview('delete_file', {}).rows[0].text).toContain('contents');
  });
});
