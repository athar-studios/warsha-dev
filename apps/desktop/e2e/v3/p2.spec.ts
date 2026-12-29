import { expect, test } from '@playwright/test';

import { openV3 } from './support';

// P2: the Bench rail and the Artifacts tab window their lists. Real shipped components, trusted
// browser clicks, credential-free RPC fixtures.
test('P2 bench rail windows a 130-run project and Show more reveals the next window', async ({
  page,
}) => {
  const runs = Array.from({ length: 130 }, (_, i) => ({
    id: `run-n${i}`,
    projectId: 'proj-ui',
    stage: 'code',
    status: 'completed',
    startedAt: '2026-10-05T07:00:00.000Z',
    updatedAt: '2026-10-05T09:45:00.000Z',
    run_mode: 'agent',
  }));
  await openV3(page, '/p/proj-ui/r/run-n0/overview', {
    lang: 'en',
    mode: 'advanced',
    fixtures: {
      // One project group so the rail windows the same 130 runs once (G = 1 below).
      'projects.list': {
        result: [
          {
            id: 'proj-ui',
            name: 'Warsha Bench Window',
            createdAt: '2026-10-01T08:00:00.000Z',
            updatedAt: '2026-10-05T09:45:00.000Z',
          },
        ],
      },
      'runs.list': { result: runs },
    },
  });
  // The `runs.list` override answers every project with the same 130 runs, so each project group
  // windows independently: with G groups the rail mounts G x window rows.
  const rows = page.locator('[data-testid="bench-rail"] [data-action="bench.run.select"]');
  const buttons = page.locator('[data-testid="bench-rail"] [data-action="bench.runs.show_more"]');
  await expect(buttons.first()).toBeVisible();
  const groups = await buttons.count();
  // The fixture answers exactly one project, so the rail windows the 130 runs exactly once.
  expect(groups).toBe(1);
  expect(groups).toBeGreaterThan(0);
  await expect(rows).toHaveCount(50 * groups);
  await expect(buttons.first()).toContainText('50 of 130');
  for (let n = 0; n < groups; n += 1) await buttons.nth(n).click();
  await expect(rows).toHaveCount(100 * groups);
  // The 100 -> 130 click empties each group's button, so the remaining ones always sit first.
  for (let n = 0; n < groups; n += 1) await buttons.first().click();
  await expect(rows).toHaveCount(130 * groups);
  await expect(buttons).toHaveCount(0);
});

test('P2 artifacts tab windows a 120-artifact run and Show more reveals the rest', async ({
  page,
}) => {
  const artifacts = Array.from({ length: 120 }, (_, i) => ({
    name: `artifact_${String(i).padStart(3, '0')}`,
    content: `# artifact ${i}`,
    stage: 'prd_spec',
    role: 'pm',
    created_at: '2026-10-05T07:10:00.000Z',
    updated_at: '2026-10-05T07:10:00.000Z',
    version: 1,
  }));
  await openV3(page, '/p/proj-ui/r/run-code/artifacts', {
    lang: 'en',
    mode: 'advanced',
    fixtures: { 'runs.artifacts': { result: artifacts } },
  });
  const cards = page.getByText(/^artifact_\d{3}$/);
  await expect(cards).toHaveCount(50);
  const more = page.getByTestId('bench-artifacts-show-more');
  await more.click();
  await expect(cards).toHaveCount(100);
  await more.click();
  await expect(cards).toHaveCount(120);
  await expect(more).toHaveCount(0);
});
