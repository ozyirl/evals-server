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
      criteria: Record<string, string>;
    };

export interface JevGate {
  decision: 'ENHANCE' | 'KEEP';
  /** How concentrated the distribution is, as Jev reports it. */
  confidence: number;
  probabilities: { ENHANCE: number; KEEP: number };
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

  /** The first-pass gate: should this photo be enhanced, and how sure is that? */
  async decide(image: Image): Promise<JevGate> {
    const answers = await this.ask(
      { photo: '<photo>' },
      { '<photo>': await toJevImage(image) },
      {
        decision: {
          type: 'choice',
          instructions:
            'Should the food-delivery photo in `photo` be edited before customers see it? Judge the photo, not the food: a casual, non-studio photo with a normal table background is fine as it is. Editing costs compute and can invent details, so only meaningful visual problems justify it.',
          criteria: {
            ENHANCE:
              'The photo has meaningful problems an edit would fix: too dark or overexposed, blurry, important food cropped or lost in empty space, a cluttered background that distracts from the dish, washed-out or unnatural colour, or heavy compression and noise.',
            KEEP: 'The dish is clear and presentable already; any edit would be minor and cosmetic.',
          },
        },
      },
    );
    const answer = answers.decision as ChoiceAnswer;
    const probabilities = {
      ENHANCE: answer.probabilities.ENHANCE ?? 0,
      KEEP: answer.probabilities.KEEP ?? 0,
    };
    return {
      decision:
        probabilities.ENHANCE >= probabilities.KEEP ? 'ENHANCE' : 'KEEP',
      confidence: answer.confidence,
      probabilities,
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
