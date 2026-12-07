// apps/desktop/src/v3/pages/factory/Floor.test.tsx
// Design pass: GUI re-test 3 saw the break-area label («منطقة الاستراحة») touch its neighbouring station box.
// These pin the geometry (label clear of the station row and above its own box) and the RTL mirror.
import { cleanup, render, screen } from '@testing-library/react';
import { translate } from '@warsha/i18n/v3';
import React from 'react';
import { describe, expect, it } from 'vitest';

import {
  AGENT_RADIUS,
  Floor,
  markerPosition,
  markerRoleKey,
  showsNeedsYou,
  STATIONS,
} from './Floor';
import type { AgentStatus } from './state';

const t = (key: string): string => key;

describe('marker role marks come from the catalog (F-1)', () => {
  it.each(['en', 'ar'] as const)('every role, including the owner, has a short mark in %s', (locale) => {
    for (const role of ['owner', 'intake', 'p_m', 'q_a', 'secretary', 'mystery_role', null]) {
      const key = markerRoleKey(role);
      const mark = translate(locale, key);
      expect(mark, String(role)).not.toBe(key);
      expect(mark.length, String(role)).toBeLessThanOrEqual(3);
    }
  });
});

function agent(overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    key: 'run-1:coder',
    runId: 'run-1',
    role: 'coder',
    state: 'idle',
    stage: null,
    lastAction: '',
    lastUpdated: '1970-01-01T00:00:00.000Z',
    costCents: 0,
    model: null,
    handoffFrom: null,
    ...overrides,
  };
}

function idler(key: string): AgentStatus {
  return {
    key,
    runId: 'run-1',
    role: 'coder',
    state: 'idle',
    stage: null,
    lastAction: '',
    lastUpdated: '1970-01-01T00:00:00.000Z',
    costCents: 0,
    model: null,
    handoffFrom: null,
  } as unknown as AgentStatus;
}

function draw(dir: 'ltr' | 'rtl', agents: AgentStatus[] = []): SVGSVGElement {
  render(
    <Floor
      agents={agents}
      nowMs={0}
      reducedMotion
      onSelect={() => undefined}
      selectedKey={null}
      swarmCounts={new Map()}
      t={t}
      dir={dir}
    />
  );
  return screen.getByTestId('factory-floor').querySelector('svg') as SVGSVGElement;
}

function num(element: Element, attr: string): number {
  return Number(element.getAttribute(attr));
}

describe('Factory floor geometry', () => {
  it('keeps the break-area label clear of the station row and above its own box', () => {
    const svg = draw('ltr');
    const rects = Array.from(svg.querySelectorAll('rect'));
    const stationBottom = Math.max(
      ...rects
        .filter((r) => !r.hasAttribute('stroke-dasharray'))
        .map((r) => num(r, 'y') + num(r, 'height'))
    );
    const breakBox = rects.find((r) => r.hasAttribute('stroke-dasharray')) as SVGRectElement;
    const label = screen.getByTestId('factory-break-label');
    const labelTop = num(label, 'y') - num(label, 'font-size');

    expect(labelTop).toBeGreaterThanOrEqual(stationBottom + 8);
    expect(num(label, 'y')).toBeLessThan(num(breakBox, 'y'));
    const viewHeight = Number((svg.getAttribute('viewBox') ?? '').split(' ')[3]);
    expect(num(breakBox, 'y') + num(breakBox, 'height')).toBeLessThanOrEqual(viewHeight);
  });

  it('mirrors the floor in RTL so work flows right to left', () => {
    const ltr = draw('ltr', [idler('a1')]);
    const ltrFirstStation = num(ltr.querySelectorAll('rect')[0], 'x');
    const ltrIdler = screen.getByTestId('factory-agent-a1').getAttribute('transform');
    cleanup();

    const rtl = draw('rtl', [idler('a1')]);
    const first = rtl.querySelectorAll('rect')[0];
    // Planning (the first station) moves from the left edge to the right edge.
    expect(num(first, 'x') + num(first, 'width')).toBe(1000 - ltrFirstStation);
    expect(screen.getByTestId('factory-agent-a1').getAttribute('transform')).not.toBe(ltrIdler);
  });

  it('stands an agent waiting on the owner at Your decisions, not in the break area', () => {
    const waiting = markerPosition(
      agent({ state: 'waiting_on_owner', stage: 'gate_a' }),
      0,
      [agent({ state: 'waiting_on_owner', stage: 'gate_a' })]
    );
    expect(waiting.stationKey).toBe('gates');
    expect(waiting.y).not.toBe(258);
    const idle = markerPosition(agent({ state: 'idle', stage: null }), 0, [agent()]);
    expect(idle.stationKey).toBeNull();
    expect(idle.y).toBe(258);
  });

  it('spreads agents that share a station so Needs-you labels do not share one point', () => {
    const waiting = Array.from({ length: 6 }, (_, index) =>
      agent({
        key: `run-${index}:intake`,
        runId: `run-${index}`,
        role: 'intake',
        state: 'waiting_on_owner',
        stage: 'gate_a',
      })
    );
    const positions = waiting.map((status, index) => markerPosition(status, index, waiting));
    expect(positions.every((position) => position.stationKey === 'gates')).toBe(true);
    const xs = positions.map((position) => position.x);
    expect(new Set(xs).size).toBe(6);
    expect(positions.every((position) => position.y === positions[0].y)).toBe(true);
    // Six circles stay inside the station box and the floor (view width 1000).
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(650 + 11);
    expect(Math.max(...xs)).toBeLessThanOrEqual(800 - 11);
  });

  it('keeps six markers per station apart and inside every station box', () => {
    // Floor re-audit at 1a6711d: `التسليم` was the narrowest station (130 units),
    // so a slot gap of (130 - 32) / 5 = 19.6 put its circles 19.6 apart while a
    // marker is 22 across — five circle-on-circle overlaps on a release crew.
    const svg = draw('ltr');
    const stationRects = Array.from(svg.querySelectorAll('rect')).filter(
      (rect) => !rect.hasAttribute('stroke-dasharray')
    );
    expect(stationRects).toHaveLength(STATIONS.length);

    for (const [stationIndex, station] of STATIONS.entries()) {
      const crew = Array.from({ length: 6 }, (_, index) =>
        agent({
          key: `run-${index}:crew`,
          runId: `run-${index}`,
          role: 'coder',
          state: station.key === 'gates' ? 'waiting_on_owner' : 'working',
          stage: station.stages[0],
        })
      );
      const positions = crew.map((status, index) => markerPosition(status, index, crew));
      expect(positions.every((position) => position.stationKey === station.key)).toBe(true);
      const xs = positions.map((position) => position.x);
      expect(positions.every((position) => position.y === positions[0].y)).toBe(true);
      for (let index = 1; index < xs.length; index += 1) {
        expect(xs[index] - xs[index - 1]).toBeGreaterThanOrEqual(AGENT_RADIUS * 2);
      }
      // Every drawn circle keeps its whole radius inside its station box.
      const rect = stationRects[stationIndex];
      const left = num(rect, 'x');
      const right = left + num(rect, 'width');
      expect(num(rect, 'width')).toBe(station.width);
      expect(Math.min(...xs) - AGENT_RADIUS).toBeGreaterThanOrEqual(left);
      expect(Math.max(...xs) + AGENT_RADIUS).toBeLessThanOrEqual(right);
    }
  });

  it('paints Needs you once for six waiting agents at one station', () => {
    const waiting = Array.from({ length: 6 }, (_, index) =>
      agent({
        key: `run-${index}:intake`,
        runId: `run-${index}`,
        role: 'intake',
        state: 'waiting_on_owner',
        stage: 'gate_a',
      })
    );
    const shown = waiting.map((status, index) => showsNeedsYou(status, index, waiting));
    expect(shown.filter(Boolean)).toHaveLength(1);
    expect(shown[0]).toBe(true);

    draw('ltr', waiting);
    const labels = screen.getAllByTestId('factory-needs-you');
    expect(labels).toHaveLength(1);
    expect(labels[0].textContent).toBe('factory.needsYou');
    // Centered on Your decisions (x 650, width 150), so the caption stays on the floor.
    const host = labels[0].parentElement as Element;
    const hostX = Number(host.getAttribute('transform')?.match(/-?\d+(\.\d+)?/)?.[0]);
    expect(hostX + num(labels[0], 'x')).toBe(725);
  });

  it('paints the catalog short role, not a three-character slice of the role id', () => {
    expect(markerRoleKey('intake')).toBe('factory.role.intake');
    expect(markerRoleKey(null)).toBe('factory.role.unknown');
    expect(markerRoleKey('owner')).toBe('factory.role.owner');
    expect(markerRoleKey('p_m')).toBe('factory.role.pm');
    expect(markerRoleKey('q_a')).toBe('factory.role.qa');
    expect(markerRoleKey('mystery_role')).toBe('factory.role.unknown');
    draw('ltr', [
      agent({ key: 'run-1:intake', role: 'intake', state: 'waiting_on_owner', stage: 'gate_a' }),
    ]);
    const marker = screen.getByTestId('factory-agent-run-1:intake');
    const initials = marker.querySelector('text');
    expect(initials?.textContent).toBe('factory.role.intake');
    expect(initials?.textContent).not.toBe('int');
  });

  it('draws markers with declared status tokens only', () => {
    const svg = draw('ltr', [idler('a1')]);
    const circle = svg.querySelector('circle') as SVGCircleElement;
    expect(circle.getAttribute('fill')).toBe('var(--w-surface)');
    expect(circle.getAttribute('stroke')).toBe('var(--w-line-strong)');
  });

  it('disables pointer events on non-interactive marker text and isolates Needs you from marker groups', () => {
    const waiting = [
      agent({
        key: 'run-1:intake',
        runId: 'run-1',
        role: 'intake',
        state: 'waiting_on_owner',
        stage: 'gate_a',
      }),
    ];
    draw('ltr', waiting);
    const marker = screen.getByTestId('factory-agent-run-1:intake');
    const markerTexts = Array.from(marker.querySelectorAll('text'));
    expect(markerTexts).toHaveLength(1);
    expect(markerTexts[0].getAttribute('pointer-events')).toBe('none');

    const label = screen.getByTestId('factory-needs-you');
    expect(marker.contains(label)).toBe(false);
    expect(label.parentElement?.classList.contains('factory-floor__agent')).toBe(false);
    expect(label.parentElement?.getAttribute('pointer-events')).toBe('none');
  });

  it('renders at most one break-area idle caption clear of all idle circles', () => {
    const manyIdlers = Array.from({ length: 12 }, (_, index) => idler(`idle-${index}`));
    const svg = draw('rtl', manyIdlers);
    const captions = screen.getAllByTestId('factory-idle-caption');
    expect(captions).toHaveLength(1);
    expect(captions[0].parentElement?.getAttribute('pointer-events')).toBe('none');

    const breakBox = svg.querySelector('rect[stroke-dasharray]') as SVGRectElement;
    const captionY = num(captions[0], 'y');
    const captionFont = num(captions[0], 'font-size');
    // Caption sits inside the break box and strictly above row-0 circles (y=258, r=11 -> top 247).
    expect(captionY - captionFont).toBeGreaterThan(num(breakBox, 'y'));
    expect(captionY + 3).toBeLessThan(258 - 11);

    // Every idle marker keeps a <title> tooltip without rendering overlapping <text> captions inside.
    for (const entry of manyIdlers) {
      const marker = screen.getByTestId(`factory-agent-${entry.key}`);
      expect(marker.querySelectorAll('text')).toHaveLength(1);
      expect(marker.querySelector('title')?.textContent).toBe('factory.idleDuration');
    }
  });
});
