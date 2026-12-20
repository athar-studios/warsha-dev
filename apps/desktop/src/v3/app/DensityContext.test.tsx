import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  APP_MODE_STORAGE_KEY,
  DensityProvider,
  useDensity,
} from './DensityContext';

function DensityProbe(): React.ReactElement {
  const { mode, density, setMode, setDensity } = useDensity();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <span data-testid="density">{density}</span>
      <button type="button" onClick={() => setMode('simple')}>
        simple
      </button>
      <button type="button" onClick={() => setMode('factory')}>
        factory
      </button>
      <button type="button" onClick={() => setMode('developers')}>
        developers
      </button>
      <button type="button" onClick={() => setDensity('comfortable')}>
        force-comfortable
      </button>
    </div>
  );
}

describe('DensityContext', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-mode');
    document.documentElement.removeAttribute('data-density');
  });

  it.each([
    ['simple', 'comfortable'],
    ['factory', 'compact'],
    ['developers', 'compact'],
  ] as const)('derives initial density %s -> %s when initialMode is set', (initialMode, expected) => {
    render(
      <DensityProvider initialMode={initialMode}>
        <DensityProbe />
      </DensityProvider>
    );
    expect(screen.getByTestId('mode').textContent).toBe(initialMode);
    expect(screen.getByTestId('density').textContent).toBe(expected);
    expect(document.documentElement.getAttribute('data-mode')).toBe(initialMode);
    expect(document.documentElement.getAttribute('data-density')).toBe(expected);
  });

  it.each([
    ['simple', 'comfortable'],
    ['factory', 'compact'],
    ['developers', 'compact'],
  ] as const)('derives initial density %s -> %s from stored app mode on reload', (storedMode, expected) => {
    window.localStorage.setItem(APP_MODE_STORAGE_KEY, storedMode);
    render(
      <DensityProvider>
        <DensityProbe />
      </DensityProvider>
    );
    expect(screen.getByTestId('mode').textContent).toBe(storedMode);
    expect(screen.getByTestId('density').textContent).toBe(expected);
    expect(document.documentElement.getAttribute('data-density')).toBe(expected);
  });

  it('matches setMode density transitions across simple, factory, and developers', () => {
    render(
      <DensityProvider initialMode="simple">
        <DensityProbe />
      </DensityProvider>
    );
    expect(screen.getByTestId('density').textContent).toBe('comfortable');

    fireEvent.click(screen.getByRole('button', { name: 'factory' }));
    expect(screen.getByTestId('mode').textContent).toBe('factory');
    expect(screen.getByTestId('density').textContent).toBe('compact');

    fireEvent.click(screen.getByRole('button', { name: 'developers' }));
    expect(screen.getByTestId('mode').textContent).toBe('developers');
    expect(screen.getByTestId('density').textContent).toBe('compact');

    fireEvent.click(screen.getByRole('button', { name: 'simple' }));
    expect(screen.getByTestId('mode').textContent).toBe('simple');
    expect(screen.getByTestId('density').textContent).toBe('comfortable');
  });

  it('respects explicit initialDensity override', () => {
    render(
      <DensityProvider initialMode="factory" initialDensity="comfortable">
        <DensityProbe />
      </DensityProvider>
    );
    expect(screen.getByTestId('mode').textContent).toBe('factory');
    expect(screen.getByTestId('density').textContent).toBe('comfortable');
  });
});
