import {
  ImageQualityAnnotation,
  LOW_CONFIDENCE_THRESHOLD,
  routeByConfidence,
} from './image-quality.graph';
import { ImageQualityAssessment } from '../image-quality/image-quality.service';
import { JEV_GATE_POLICY } from '../jev/jev.service';

function assessment(
  overrides: Partial<ImageQualityAssessment> = {},
): ImageQualityAssessment {
  return {
    decision: 'KEEP',
    confidence: 0.9,
    scores: {
      lighting: 8,
      sharpness: 8,
      composition: 8,
      background: 8,
      color: 8,
      overall: 8,
    },
    issues: [],
    reason: 'looks fine',
    ...overrides,
  };
}

const state = (a: ImageQualityAssessment) =>
  ({
    assessment: a,
    gate: {
      decider: 'gemini',
      model: 'gemini',
      decision: a.decision,
      confidence: a.confidence,
      probabilities: null,
      shadow: null,
    },
  }) as typeof ImageQualityAnnotation.State;

describe('routeByConfidence', () => {
  it("shares its threshold with the Jev gate's confidence scale", () => {
    expect(JEV_GATE_POLICY.gateConfidence).toBe(LOW_CONFIDENCE_THRESHOLD);
  });

  it('labels confident assessments', () => {
    expect(routeByConfidence(state(assessment({ confidence: 0.95 })))).toBe(
      'label',
    );
  });

  it('flags low-confidence assessments for review', () => {
    expect(routeByConfidence(state(assessment({ confidence: 0.2 })))).toBe(
      'flagForReview',
    );
  });

  it('treats the threshold itself as confident', () => {
    expect(
      routeByConfidence(
        state(assessment({ confidence: LOW_CONFIDENCE_THRESHOLD })),
      ),
    ).toBe('label');
  });

  it("routes on the gate's confidence, not Gemini's, on a Jev run", () => {
    const jevRun = state(assessment({ confidence: 0.95 }));
    jevRun.gate = { ...jevRun.gate, decider: 'jev', confidence: 0.3 };
    expect(routeByConfidence(jevRun)).toBe('flagForReview');
  });
});
