import { useT } from '@warsha/i18n/v3';
import React, { useCallback, useEffect, useState } from 'react';

import { PullRequestPanel } from '../../components/PullRequestPanel';

export function PullRequestDecisions({
  projects,
  onPendingChange,
}: {
  projects: { id: string; name: string }[];
  onPendingChange?: (count: number) => void;
}): React.ReactElement | null {
  const t = useT();
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    const total = Object.values(counts).reduce((acc, n) => acc + n, 0);
    onPendingChange?.(total);
  }, [counts, onPendingChange]);

  const updateCount = useCallback((projectId: string, count: number) => {
    setCounts((prev) => (prev[projectId] === count ? prev : { ...prev, [projectId]: count }));
  }, []);

  if (projects.length === 0) return null;

  return (
    <section aria-label={t('inbox.pr.title')}>
      {projects.map((project) => (
        <PullRequestPanel
          key={project.id}
          projectId={project.id}
          filterPendingGate
          compactEmpty
          title={`${t('inbox.pr.title')} · ${project.name}`}
          subtitle={t('inbox.pr.before_merge')}
          onPendingChange={(count) => updateCount(project.id, count)}
        />
      ))}
    </section>
  );
}
