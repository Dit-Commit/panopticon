import { describe, expect, it } from 'vitest';
import { uniqueEvents } from '../src/sentinel/uniqueEvents';

describe('uniqueEvents', () => {
  it('keeps the first copy of an event listed twice, in order', () => {
    const list = [{ event_id: 'a', n: 1 }, { event_id: 'b', n: 2 }, { event_id: 'a', n: 3 }];
    expect(uniqueEvents(list)).toEqual([{ event_id: 'a', n: 1 }, { event_id: 'b', n: 2 }]);
  });
});
