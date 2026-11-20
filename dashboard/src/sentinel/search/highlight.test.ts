import { describe, expect, it } from 'vitest';
import { highlight } from './highlight';
import { remember } from './cache';

describe('highlight', () => {
  it('marks matched characters case-insensitively', () => {
    expect(highlight('Maria Doe', 'mar')).toEqual([{ text: 'Mar', hit: true }, { text: 'ia Doe', hit: false }]);
  });
  it('returns the whole title unmarked for an empty query', () => {
    expect(highlight('Maria Doe', '  ')).toEqual([{ text: 'Maria Doe', hit: false }]);
  });
  it('marks every term and merges overlaps', () => {
    expect(highlight('Review unapproved AI tools', 'ai tool')).toEqual([
      { text: 'Review unapproved ', hit: false }, { text: 'AI', hit: true }, { text: ' ', hit: false }, { text: 'tool', hit: true }, { text: 's', hit: false }]);
  });
});

describe('remember', () => {
  it('reuses the result while dependencies are identical', () => {
    const dep = {}; let builds = 0;
    const build = () => ++builds;
    expect(remember('t1', [dep], build)).toBe(1);
    expect(remember('t1', [dep], build)).toBe(1);
    expect(remember('t1', [{}], build)).toBe(2);
  });
});
