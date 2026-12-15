import type { ImageQaResult } from '../image-qa/image-qa.schema';
import {
  QA_GOAL_THRESHOLDS,
  JEV_QA_GOAL_THRESHOLDS,
} from '../evals/eval-summary';

/** Use policy data only. Free-form verdict text stays in the untrusted user message. */
export function retryGuidance(qa: ImageQaResult): string {
  const t = qa.judge === 'jev' ? JEV_QA_GOAL_THRESHOLDS : QA_GOAL_THRESHOLDS;
  const rules: string[] = [];
  if (
    qa.preservationViolations.length ||
    qa.scores.preservation < t.preservation
  ) {
    rules.push(
      'Lock every food boundary, ingredient count, portion, plate and camera position. Restrict edits to global tonal correction inside existing geometry. Name the failed preservation constraints in the plan.',
    );
  }
  if (qa.scores.artifactFree < t.artifactFree) {
    rules.push(
      'Avoid resynthesis, generative sharpening and texture reconstruction. Protect existing edges and grain. Remove the source of each reported artifact from the edit instructions.',
    );
  }
  if (!rules.length && !qa.needsReview) {
    if (!qa.improved || qa.scores.improvement < t.improvement)
      rules.push(
        'Choose the single most visible defect. State a concrete before/after target for the affected region and make that change stronger than in the previous plan without clipping highlights or crushing shadows.',
      );
    if (qa.scores.editAdherence < t.editAdherence)
      rules.push(
        'Lead the prompt with the missed high-priority change. Give one observable completion criterion per edit and resolve conflicting instructions.',
      );
  }
  if (!rules.length)
    rules.push(
      'Use the smallest unambiguous correction supported by the original. Avoid inventing detail to compensate for uncertainty.',
    );
  if (qa.iteration >= 2)
    rules.push(
      'For this further retry, simplify to one feasible correction and explain its visible target directly in the first sentence of the edit prompt.',
    );
  return rules.join('\n');
}
