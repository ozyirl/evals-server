import type { EnhancementPrompt } from '../image-prompter/image-prompter.schema';
import type { ImageQaResult } from '../image-qa/image-qa.schema';

/** Which model makes the run's threshold decisions: the confidence gate and the QA verdict. */
export const DECIDERS = ['gemini', 'jev'] as const;
export type Decider = (typeof DECIDERS)[number];

/** The first-pass ENHANCE/KEEP call the confidence gate acted on. */
export interface GateRecord {
  decider: Decider;
  model: string;
  decision: 'ENHANCE' | 'KEEP';
  confidence: number;
  /** Jev's distribution over the two labels; Gemini reports none. */
  probabilities: { ENHANCE: number; KEEP: number } | null;
  /** Jev's probability for each visual defect, which decides its call. */
  defects?: Record<string, number> | null;
  /** A crop with missing content must be retaken before editing. */
  retakeNeeded?: boolean;
  /** Development fit, observed only on compatible opt-in Jev runs. */
  jointShadow?: {
    version: string;
    decision: 'ENHANCE' | 'KEEP';
    needsReview: boolean;
  };
  /** The raw Gemini call when an optional routing policy is active. */
  originalDecision?: 'ENHANCE' | 'KEEP';
  /** The rule that turned model outputs into the call. */
  policyVersion?: string;
  /**
   * On a Jev run, what Gemini decided about the same image. It does not steer
   * the run; it pairs the two deciders on identical inputs for the eval.
   */
  shadow: {
    decider: 'gemini';
    model: string;
    decision: 'ENHANCE' | 'KEEP';
    confidence: number;
  } | null;
}

/** Where a run ended up once the loop stopped. */
export type RunOutcome =
  /** Confident KEEP: the image went to the catalogue as uploaded. */
  | 'published_original'
  /** A candidate passed LLM QA and the final check, and was published. */
  | 'published_enhanced'
  /** The assessment or the QA judge was unsure; nothing was published. */
  | 'held_for_review'
  /** No candidate passed within the attempt budget, or the final check failed. */
  | 'rejected'
  /** A second-pass provider call failed; first-pass evidence is still valid. */
  | 'error';

/** One generated candidate and what the judge made of it. */
export interface EnhancementAttempt {
  /** One-based count of generated candidates. */
  iteration: number;
  /** The plan this candidate was generated from; revised after a failed verdict. */
  prompt: EnhancementPrompt;
  /** Stored candidate, or null when storage failed or nothing was generated. */
  imageUrl: string | null;
  mimeType: string | null;
  byteSize: number | null;
  /** Null when generation or the judge call errored: no score is not a pass. */
  qa: ImageQaResult | null;
  error: string | null;
}

export interface FinalCheck {
  passed: boolean;
  checks: { name: string; passed: boolean; detail: string }[];
}

export interface EnhancementSummary {
  provider: string;
  model: string;
  maxAttempts: number;
  attempts: EnhancementAttempt[];
  passedIteration: number | null;
  finalCheck: FinalCheck | null;
}
