import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const LAYOUT_PATH = resolve(import.meta.dirname, '../src/components/Layout.tsx');

// --- T71 ---

describe('T71 dashboard navigation', () => {
  it('test_dashboard_nav_links_try_page', () => {
    // T71: Layout.tsx ends the nav with an external "Try it" link to :3200/ opening in a new tab.
    const layout = readFileSync(LAYOUT_PATH, 'utf-8');

    expect(layout).toContain('Try it');
    // Built from the current host (protocol + hostname) with :3200/
    expect(layout).toMatch(/location\.protocol/);
    expect(layout).toMatch(/location\.hostname/);
    expect(layout).toMatch(/:3200\//);
    expect(layout).toMatch(/target=["']_blank["']/);
    expect(layout).toMatch(/rel=["'][^"']*noopener[^"']*["']/);

    // Appears at the end of the nav (after the last NAV item, /employees).
    const employeesPos = layout.indexOf('/employees');
    const tryItPos = layout.indexOf('Try it');
    expect(employeesPos).toBeGreaterThan(-1);
    expect(tryItPos).toBeGreaterThan(employeesPos);
  });
});
