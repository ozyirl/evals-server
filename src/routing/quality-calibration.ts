import type { ImageQualityAssessment } from '../image-quality/image-quality.service';

export type Call = ImageQualityAssessment['decision'];
type Input = Pick<ImageQualityAssessment, 'decision' | 'confidence'> & {
  scores: Pick<ImageQualityAssessment['scores'], 'overall'>;
};
export const REVIEW_FLOOR = 0.6;

// Ordered from least to most intervention. Never suppress an existing ENHANCE.
export const POLICIES = [
  'original',
  'overall-7',
  'overall-7.5',
  'overall-8',
] as const;
export type Policy = (typeof POLICIES)[number];
const thresholds: Record<Exclude<Policy, 'original'>, number> = {
  'overall-7': 7,
  'overall-7.5': 7.5,
  'overall-8': 8,
};

export function configuredPolicy(raw = process.env.GEMINI_GATE_POLICY): Policy {
  const policy = POLICIES.find((key) => key === raw);
  if (!raw) return 'original';
  if (!policy) throw new Error('Invalid GEMINI_GATE_POLICY');
  return policy;
}

export function decide(input: Input, policy: Policy): Call {
  if (policy === 'original' || input.confidence < REVIEW_FLOOR)
    return input.decision;
  return input.scores.overall <= thresholds[policy]
    ? 'ENHANCE'
    : input.decision;
}

export function fitPolicy(
  training: readonly (Input & { human: Call })[],
): Policy {
  let best: Policy = 'original';
  let high = -1;
  for (const policy of POLICIES) {
    const correct = training.filter(
      (r) => decide(r, policy) === r.human,
    ).length;
    if (correct > high) {
      high = correct;
      best = policy;
    }
  }
  return best;
}
