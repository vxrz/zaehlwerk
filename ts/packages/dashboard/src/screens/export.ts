import type { ApiClient } from '../api/client.js';
import type { StatsQuestion } from '../api/types.js';
import { downloadBlob } from './common53.js';

/** Sections that have a download button: those that show stats answers. */
export const NO_EXPORT: ReadonlySet<string> = new Set(['unused', 'access-log']);

/**
 * Downloads the answers to `questions` as one CSV file. Each answer is the
 * server's own CSV (first section, empty line, rows); several answers follow
 * each other, separated by an empty line. Nothing is computed here. The file
 * is named from the section and the first question's period, both of which
 * are made of letters, digits and hyphens.
 */
export async function downloadAnswers(
  client: ApiClient,
  section: string,
  questions: StatsQuestion[],
): Promise<void> {
  const first = questions[0];
  if (first === undefined) throw new Error('nothing to export');
  const parts = await client.statsAllCsv(questions);
  const csv = parts.join('\r\n');
  downloadBlob(
    new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    `zaehlwerk-${section}-${first.period.from}_${first.period.to}.csv`,
  );
}
