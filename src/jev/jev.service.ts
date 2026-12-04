import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import sharp from 'sharp';
import type { EnhancementPrompt } from '../image-prompter/image-prompter.schema';

const ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
const TIMEOUT_MS = 20_000;

/** Jev's image limits: each side 280 to 1568 px, PNG or JPEG only, never resized for you. */
const MIN_SIDE = 280;
const MAX_SIDE = 1568;

type Image = { buffer: Buffer; mimeType: string };

type NoulAnswer = { type: 'noul'; noul: number };
type ChoiceAnswer = {
  type: 'choice';
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
};
type Question =
  | { type: 'noul'; instructions: string }
  | {
      type: 'choice';
      instructions: string;
      criteria: Record<string, unknown>;
    };

/**
 * What the photo is for, sent as state so every question judges it against
 * the same use and standard rather than in the abstract.
 */
const LISTING = {
  where: "hero photo on a restaurant's dish listing in a food-delivery app",
  audience: 'hungry customers deciding what to order on a phone',
  standard:
    'sharp, well lit, natural colour, the dish clearly visible and appetising; it does not have to be a studio shot',
};

/**
 * One yes/no question per visual defect. Asked separately because "edit if
 * any serious problem" is an any-of rule: a single holistic question blurred
 * a clear low-resolution signal into a coin flip.
 */
export const GATE_DEFECTS = {
  blurry: 'Is the food in `photo` blurry, soft or out of focus?',
  low_res:
    'Does `photo` show low resolution, pixelation, JPEG blockiness or heavy noise?',
  dark: 'Is `photo` too dark or underexposed to see the food well?',
  overexposed:
    'Is `photo` overexposed, with blown-out highlights that lose detail on the food?',
  dull_colour: 'Are the colours in `photo` dull, washed out or unnatural?',
  cluttered:
    'Does clutter or a messy background in `photo` pull attention away from the dish?',
  badly_framed:
    'Is the dish in `photo` badly framed: cut off, tilted, tiny in the frame or lost in empty space?',
} as const;

export type GateDefect = keyof typeof GATE_DEFECTS;

/**
 * ENHANCE once any defect is likely, KEEP once every defect is unlikely, and
 * a human's call in between. Provisional: set from two labelled photos (worst
 * defect 0.78 on the one needing an edit, 0.32 on the one that did not) and
 * due to be refit once more runs are labelled.
 */
export const JEV_GATE_POLICY = {
  version: 'jev-gate-defects-v1',
  enhanceAt: 0.6,
  keepBelow: 0.5,
  /** Must equal LOW_CONFIDENCE_THRESHOLD in the graph; a test holds them together. */
  gateConfidence: 0.6,
} as const;

export interface JevGate {
  decision: 'ENHANCE' | 'KEEP';
  /**
   * Distance from the undecided band, scaled so leaving the band lands on the
   * graph's 0.6 gate: clear calls clear it, calls inside the band are held.
   */
  confidence: number;
  /** The holistic ENHANCE/KEEP call; decides only inside the undecided band. */
  probabilities: { ENHANCE: number; KEEP: number };
  /** Probability that each defect is present. */
  defects: Record<GateDefect, number>;
  policyVersion: string;
}

/** Applies JEV_GATE_POLICY to the defect probabilities and the holistic call. */
export function gateFromDefects(
  defects: Record<GateDefect, number>,
  probabilities: { ENHANCE: number; KEEP: number },
): Pick<JevGate, 'decision' | 'confidence'> {
  const { enhanceAt, keepBelow, gateConfidence } = JEV_GATE_POLICY;
  const worst = Math.max(...Object.values(defects));
  const headroom = 1 - gateConfidence;

  if (worst >= enhanceAt) {
    return {
      decision: 'ENHANCE',
      confidence:
        gateConfidence + (headroom * (worst - enhanceAt)) / (1 - enhanceAt),
    };
  }
  if (worst < keepBelow) {
    return {
      decision: 'KEEP',
      confidence: gateConfidence + (headroom * (keepBelow - worst)) / keepBelow,
    };
  }
  // Undecided: lean on the holistic call, but stay under the gate so a
  // person sees it. Nearer a band edge reads as slightly more certain.
  const half = (enhanceAt - keepBelow) / 2;
  const fromCentre = Math.abs(worst - (keepBelow + half));
  return {
    decision: probabilities.ENHANCE >= probabilities.KEEP ? 'ENHANCE' : 'KEEP',
    confidence: Math.min(
      (gateConfidence * fromCentre) / half,
      gateConfidence - 0.01,
    ),
  };
}

/** Probability that each acceptance condition holds for the candidate. */
export interface JevQaScores {
  improvement: number;
  editAdherence: number;
  preservation: number;
  artifactFree: number;
}

/**
 * TypeSafe's System One model as a decision-maker: it returns calibrated
 * probabilities for fixed questions instead of free text, so the gate and the
 * QA policy can threshold on them directly. Called over plain HTTP; the SDK
 * needs Node 22 and adds nothing this needs.
 */
@Injectable()
export class JevService {
  readonly modelName = process.env.TYPESAFE_MODEL ?? 'jev-latest';
  private readonly apiKey = process.env.TYPESAFE_API_KEY;

  get configured(): boolean {
    return Boolean(this.apiKey);
  }

  /**
   * The first-pass gate. One request asks a holistic ENHANCE/KEEP question
   * and one yes/no question per defect, in parallel; the defects decide.
   */
  async decide(image: Image): Promise<JevGate> {
    const answers = await this.ask(
      { photo: '<photo>', listing: LISTING },
      { '<photo>': await toJevImage(image) },
      {
        decision: {
          type: 'choice',
          instructions:
            'Does `photo` meet the standard in `listing.standard` for `listing.where`, or does it need an edit first?',
          criteria: {
            ENHANCE: {
              description:
                'Falls short of the listing standard in a way an edit would visibly fix.',
              signs: [
                'soft focus, blur or motion blur',
                'low resolution, pixelation, JPEG blockiness or noise',
                'too dark, underexposed or blown highlights',
                'dull, washed-out or unnatural colour',
                'clutter that pulls attention from the dish',
              ],
              not_for:
                'a photo that is already sharp and clear but simply not studio-styled',
            },
            KEEP: {
              description:
                'Already meets the listing standard; an edit would change little a customer would notice.',
              signs: [
                'the food is in focus with visible texture',
                'even, adequate light',
                'natural colour',
                'the dish fills the frame',
              ],
              not_for:
                'a photo with visible blur, compression artifacts or poor light, even if the food itself looks good',
            },
          },
        },
        ...Object.fromEntries(
          Object.entries(GATE_DEFECTS).map(([key, instructions]) => [
            key,
            { type: 'noul' as const, instructions },
          ]),
        ),
      },
    );
    const answer = answers.decision as ChoiceAnswer;
    const probabilities = {
      ENHANCE: answer.probabilities.ENHANCE ?? 0,
      KEEP: answer.probabilities.KEEP ?? 0,
    };
    const defects = Object.fromEntries(
      Object.keys(GATE_DEFECTS).map((key) => [
        key,
        (answers[key] as NoulAnswer).noul,
      ]),
    ) as Record<GateDefect, number>;
    return {
      ...gateFromDefects(defects, probabilities),
      probabilities,
      defects,
      policyVersion: JEV_GATE_POLICY.version,
    };
  }

  /** The QA verdict: one yes/no question per acceptance condition. */
  async judge(
    original: Image,
    candidate: Image,
    plan: EnhancementPrompt,
  ): Promise<JevQaScores> {
    const [originalImage, candidateImage] = await Promise.all([
      toJevImage(original),
      toJevImage(candidate),
    ]);
    const answers = await this.ask(
      {
        original: '<original>',
        candidate: '<candidate>',
        plan: {
          edits: plan.edits.map((edit) => edit.instruction),
          preserve: plan.preserve,
          avoid: plan.negativePrompt,
        },
      },
      { '<original>': originalImage, '<candidate>': candidateImage },
      {
        improvement: {
          type: 'noul',
          instructions:
            'Is `candidate` a visible net improvement over `original` in lighting, sharpness, colour, composition or background? An unchanged or merely different image is not an improvement.',
        },
        editAdherence: {
          type: 'noul',
          instructions:
            'Compared with `original`, does `candidate` carry out the edits listed in `plan.edits`?',
        },
        preservation: {
          type: 'noul',
          instructions:
            'Does `candidate` show exactly the same food as `original` (same ingredients, portions, arrangement and serving vessel) and keep everything listed in `plan.preserve`?',
        },
        artifactFree: {
          type: 'noul',
          instructions:
            'Is `candidate` free of generation artifacts that `original` does not have: invented details, distortion, halos, unnatural colours, text or watermarks?',
        },
      },
    );
    const p = (key: keyof JevQaScores) => (answers[key] as NoulAnswer).noul;
    return {
      improvement: p('improvement'),
      editAdherence: p('editAdherence'),
      preservation: p('preservation'),
      artifactFree: p('artifactFree'),
    };
  }

  private async ask(
    state: Record<string, unknown>,
    assets: Record<string, Buffer>,
    questions: Record<string, Question>,
  ): Promise<Record<string, NoulAnswer | ChoiceAnswer>> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException('TYPESAFE_API_KEY is not set');
    }
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'TypeSafe-Danger-Zone-Images': 'true',
      },
      body: JSON.stringify({
        model: this.modelName,
        state,
        questions,
        assets: Object.fromEntries(
          Object.entries(assets).map(([key, buffer]) => [
            key,
            {
              type: 'image',
              format: 'jpg',
              data_base64: buffer.toString('base64'),
            },
          ]),
        ),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`Jev responded ${response.status}: ${detail}`);
    }
    const body = (await response.json()) as {
      answers: Record<string, NoulAnswer | ChoiceAnswer>;
    };
    return body.answers;
  }
}

/**
 * Fits an image inside Jev's limits as an upright JPEG. EXIF orientation is
 * applied first because Jev strips metadata without rotating.
 */
export async function toJevImage({ buffer }: Image): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  // Orientations 5 to 8 are quarter turns, so the upright image swaps sides.
  const turned = (meta.orientation ?? 1) >= 5;
  const width = (turned ? meta.height : meta.width) ?? 0;
  const height = (turned ? meta.width : meta.height) ?? 0;
  if (!width || !height) {
    throw new BadRequestException('Could not read the image dimensions');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  let w = Math.round(width * scale);
  let h = Math.round(height * scale);
  if (Math.min(w, h) < MIN_SIDE) {
    const up = MIN_SIDE / Math.min(w, h);
    w = Math.round(w * up);
    h = Math.round(h * up);
  }
  if (Math.max(w, h) > MAX_SIDE) {
    throw new BadRequestException(
      `A ${width}x${height} image is too narrow for Jev, which needs every side between ${MIN_SIDE} and ${MAX_SIDE} px`,
    );
  }
  return sharp(buffer)
    .rotate()
    .resize(w, h, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
}
