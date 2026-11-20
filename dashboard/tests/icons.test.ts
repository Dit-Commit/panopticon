import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Icon, iconNames, type IconName } from '../src/sentinel/icons';
import { Logo, logoMarks } from '../src/sentinel/logo';

const read = (p: string) => readFileSync(resolve(import.meta.dirname, '..', p), 'utf-8');

describe('icon set', () => {
  it('draws every icon as a stroked path with round caps, 1.5 px, no fill', () => {
    for (const name of iconNames) {
      const html = renderToStaticMarkup(createElement(Icon, { name }));
      expect(html, name).toMatch(/<path d="[Mm][^"]+"/);
      expect(html, name).toContain('stroke-width="1.5"');
      expect(html, name).toContain('stroke-linecap="round"');
      expect(html, name).toContain('fill="none"');
      expect(html, name).toContain('stroke="currentColor"');
    }
  });

  it('has the outcome and severity glyphs', () => {
    for (const n of ['blocked', 'redacted', 'warned', 'logged', 'critical']) expect(iconNames).toContain(n as IconName);
  });

  it('covers every icon name the app uses', () => {
    const src = ['src/pages/Help.tsx', 'src/sentinel/nav.tsx', 'src/sentinel/Inbox.tsx', 'src/policies/PolicyForm.tsx'].map(read).join('\n');
    const used = [...src.matchAll(/<Icon name="([a-zA-Z]+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(5);
    for (const u of used) expect(iconNames, u).toContain(u as IconName);
  });
});

describe('logo', () => {
  it('has three variants that render with currentColor', () => {
    expect(Object.keys(logoMarks)).toHaveLength(3);
    for (const variant of Object.keys(logoMarks) as (keyof typeof logoMarks)[]) {
      expect(renderToStaticMarkup(createElement(Logo, { variant }))).toContain('currentColor');
    }
  });

  it('is the favicon and sits on the login page', () => {
    expect(read('index.html')).toContain('/favicon.svg');
    expect(read('public/favicon.svg')).toContain('stroke');
    expect(read('src/components/SessionGate.tsx')).toContain('<Logo');
  });
});

describe('Try it', () => {
  it('is on the Home header as a secondary button to the :3200 page in a new tab', () => {
    const home = read('src/sentinel/workspaces/Home.tsx');
    expect(home).toMatch(/<a href=\{`\$\{location\.protocol\}\/\/\$\{location\.hostname\}:3200\/`\} target="_blank" rel="noopener noreferrer"[^>]*>Try the live demo/);
  });
});
