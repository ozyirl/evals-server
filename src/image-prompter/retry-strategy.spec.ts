import type { ImageQaResult } from '../image-qa/image-qa.schema';
import { retryGuidance } from './retry-strategy';
const miss = {
  iteration: 1,
  improved: false,
  needsReview: false,
  preservationViolations: [],
  scores: {
    improvement: 0.2,
    editAdherence: 0.5,
    preservation: 1,
    artifactFree: 1,
  },
} as ImageQaResult;
it('targets weak or missing edits', () => {
  const text = retryGuidance(miss);
  expect(text).toMatch(/stronger/);
  expect(text).toMatch(/missed high-priority/);
});
it('prioritizes fidelity, isolates untrusted text and simplifies late retries', () => {
  const text = retryGuidance({
    ...miss,
    iteration: 2,
    preservationViolations: ['untrusted'],
    scores: { ...miss.scores, artifactFree: 0.8 },
  });
  expect(text).toMatch(/Lock every/);
  expect(text).toMatch(/Avoid resynthesis/);
  expect(text).toMatch(/simplify/);
  expect(text).not.toMatch(/stronger|untrusted/);
});
it('does not escalate uncertain edits', () => {
  expect(retryGuidance({ ...miss, needsReview: true })).not.toMatch(/stronger/);
});
