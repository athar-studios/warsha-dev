import type { StructuredSpecKit } from '@warsha/client';
import { useLocale, useT } from '@warsha/i18n/v3';
import React from 'react';

import { humanizeExpertIds, type ExpertIndex } from '../../copy/experts';
import { fromStructuredSpecKit, parseSpecKit, splitSystemDefault } from '../../copy/specKit';

/**
 * The specification kit as a person reads it (W1): every field has a name in the active language,
 * the interview topics show their answer and who chose it, and no machine label — `[covered]`,
 * `non_goals`, `Target Users:` — reaches the screen. Text without the daemon's shape is shown as is.
 */
export function SpecKitView({
  text,
  structured,
  index,
}: {
  text: string;
  structured?: StructuredSpecKit | null;
  index: ExpertIndex;
}): React.ReactElement {
  const t = useT();
  const { locale } = useLocale();
  const human = (value: string): string => humanizeExpertIds(splitSystemDefault(value).text, index, locale, t);
  const badge = (value: string): React.ReactNode =>
    splitSystemDefault(value).system ? <> <small>({t('inbox.spec.status_system')})</small></> : null;
  const parsed = structured ? fromStructuredSpecKit(structured) : parseSpecKit(text);
  if (!parsed) return <pre className="v3-spec-kit-plain">{human(text)}</pre>;
  const none = t('inbox.spec.none');
  const language = parsed.language === 'ar' || parsed.language === 'en' ? t(`inbox.spec.language_${parsed.language}`) : parsed.language;
  const list = (items: string[]): React.ReactNode =>
    items.length === 0 ? none : <ul>{items.map((item, i) => <li key={i}>{human(item)}{badge(item)}</li>)}</ul>;
  const topicName = (topic: string): string => {
    const key = `inbox.spec.topic.${topic}`;
    const label = t(key);
    return label === key ? topic.replace(/_/g, ' ') : label;
  };
  return <div className="v3-spec-kit" data-testid="spec-kit">
    <dl>
      <dt>{t('inbox.spec.problem')}</dt><dd>{human(parsed.problem) || none}{badge(parsed.problem)}</dd>
      <dt>{t('inbox.spec.target_users')}</dt><dd>{human(parsed.targetUsers) || none}{badge(parsed.targetUsers)}</dd>
      <dt>{t('inbox.spec.key_features')}</dt><dd>{list(parsed.keyFeatures)}</dd>
      <dt>{t('inbox.spec.constraints')}</dt><dd>{human(parsed.technicalConstraints) || none}{badge(parsed.technicalConstraints)}</dd>
      <dt>{t('inbox.spec.success')}</dt><dd>{list(parsed.successCriteria)}</dd>
      <dt>{t('inbox.spec.language')}</dt><dd>{language || none}</dd>
    </dl>
    {parsed.topics.length > 0 && <>
      <h4>{t('inbox.spec.direction')}</h4>
      <dl>
        {parsed.topics.map((entry) => <React.Fragment key={entry.topic}>
          <dt>{topicName(entry.topic)}</dt>
          <dd>{human(entry.value) || none} <small>({t(entry.status === 'covered' ? 'inbox.spec.status_covered' : 'inbox.spec.status_system')})</small></dd>
        </React.Fragment>)}
      </dl>
    </>}
    {parsed.restaffRequests.length > 0 && <>
      <h4>{t('inbox.spec.restaff')}</h4>
      <ul className="v3-spec-kit-notes">{parsed.restaffRequests.map((note, i) => <li key={i}>{human(note)}</li>)}</ul>
    </>}
  </div>;
}
