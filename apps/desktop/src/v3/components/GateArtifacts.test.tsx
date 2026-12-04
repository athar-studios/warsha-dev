import { render, screen, fireEvent } from '@testing-library/react';
import type { RunId } from '@warsha/client';
import { I18nProvider } from '@warsha/i18n/v3';
import { vi, it, expect } from 'vitest';

import { GateArtifacts } from './GateArtifacts';
vi.mock('../data', () => ({
  useArtifacts: () => ({
    status: 'ready',
    data: [
      {
        name: 'prd_spec.md',
        stage: 'prd_spec',
        version: 1,
        content: Array.from({ length: 20 }, (_, i) => `Specification line ${i}`).join('\n'),
      },
      {
        name: 'code_diff',
        stage: 'code',
        version: 1,
        content: '--- a/index.html\n+++ b/index.html\n@@ -0,0 +1,1 @@\n+<output>25:00</output>',
      },
    ],
  }),
}));
it('shows Gate B specification inline with bounded collapsed expansion and automatic direction', () => {
  const { container } = render(
    <I18nProvider initialLocale="en">
      <GateArtifacts runId={'run' as RunId} stage="gate_b" />
    </I18nProvider>
  );
  expect(screen.getByText('prd_spec.md')).toBeTruthy();
  const details = container.querySelector('details')!;
  expect(details.open).toBe(false);
  fireEvent.click(screen.getByText('Expand full artifact'));
  expect(details.open).toBe(true);
  expect(container.querySelector('pre[dir="auto"]')).toBeTruthy();
});

it('shows the run diff artifact through DiffView on Gate C', () => {
  render(
    <I18nProvider initialLocale="en">
      <GateArtifacts runId={'run' as RunId} stage="gate_c" />
    </I18nProvider>
  );
  expect(screen.getByTestId('gate-code-diff')).toBeTruthy();
  expect(screen.getByText('<output>25:00</output>')).toBeTruthy();
});
