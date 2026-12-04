import type { RunId } from '@warsha/client';
import { useT } from '@warsha/i18n/v3';
import { DiffView } from '@warsha/ui/v3';

import { useArtifacts } from '../data';

export function GateArtifacts({ runId, stage }: { runId?: RunId; stage: string }): JSX.Element {
  const t = useT();
  const result = useArtifacts(runId);
  const names: Record<string, string[]> = {
    gate_a: ['brief', 'idea'],
    gate_b: ['research', 'prd_spec'],
    gate_c: ['design', 'plan_tasks', 'code', 'code_diff', 'review_qa_security'],
    gate_d: ['release'],
  };
  const artifacts = (result.data ?? []).filter((artifact) =>
    (names[stage] ?? []).some(
      (name) => artifact.name.replace(/\.md$/, '') === name || artifact.stage === name
    )
  );
  return (
    <section aria-label={t('gate.artifacts')} data-testid="gate-artifacts">
      {artifacts.map((artifact) => {
        if (artifact.name.replace(/\.md$/, '') === 'code_diff') {
          return <DiffView key={`${artifact.name}-${artifact.version}`} diff={artifact.content} data-testid="gate-code-diff" />;
        }
        const text = artifact.content.slice(0, 50000);
        const lines = text.split('\n');
        const preview = (
          <pre
            dir="auto"
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              maxBlockSize: 'var(--warsha-size-artifact-preview-max)',
              overflow: 'auto',
            }}
          >
            {text}
          </pre>
        );
        return (
          <div key={`${artifact.name}-${artifact.version}`}>
            <bdi dir="auto">{artifact.name}</bdi>
            {lines.length > 12 ? (
              <>
                <pre
                  dir="auto"
                  style={{ whiteSpace: 'pre-wrap', maxBlockSize: 'var(--warsha-size-artifact-preview-compact)', overflow: 'auto' }}
                >
                  {lines.slice(0, 12).join('\n')}
                </pre>
                <details>
                  <summary>{t('gate.artifacts_expand')}</summary>
                  {preview}
                </details>
              </>
            ) : (
              preview
            )}
          </div>
        );
      })}
      {artifacts.length === 0 && (
        <p>{t(result.status === 'loading' ? 'common.loading' : 'gate.artifacts_unavailable')}</p>
      )}
    </section>
  );
}
