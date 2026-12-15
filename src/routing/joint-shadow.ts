import type { ImageQualityAssessment } from '../image-quality/image-quality.service';
import type { JevGate } from '../jev/jev.service';
import type { GateRecord } from '../agent/enhancement.types';
import { JOINT_WEIGHTS } from './joint-weights';
import { predictLogistic } from './logistic-gate';
import { REVIEW_FLOOR } from './quality-calibration';

/** Observe the paired gate without steering the live route or making another model call. */
export function jointShadow(
  assessment: ImageQualityAssessment,
  jev: JevGate,
): GateRecord['jointShadow'] | undefined {
  if (jev.policyVersion !== 'jev-gate-defects-v1' || !jev.defects) return;
  try {
    return {
      version: 'joint-a6760f25',
      decision: predictLogistic(
        { ...assessment, defects: jev.defects },
        JOINT_WEIGHTS,
      ),
      needsReview:
        Math.min(assessment.confidence, jev.confidence) < REVIEW_FLOOR,
    };
  } catch {
    // Incomplete provider features must not turn a shadow observation into a failed run.
    return undefined;
  }
}
