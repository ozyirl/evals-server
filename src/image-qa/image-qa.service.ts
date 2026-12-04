import { BadRequestException, Injectable } from '@nestjs/common';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { z } from 'zod';
import { PipelineLogService } from '../assessments/pipeline-log.service';
import {
  MAX_IMAGE_BYTES,
  SUPPORTED_IMAGE_TYPES,
} from '../image-quality/image-quality.constants';
import { enhancementPromptSchema } from '../image-prompter/image-prompter.schema';
import { JevService } from '../jev/jev.service';
import { IMAGE_QA_SYSTEM_PROMPT, IMAGE_QA_VERSION } from './image-qa.prompt';
import {
  ImageQaEvidence,
  ImageQaInput,
  ImageQaResult,
  imageQaEvidenceSchema,
} from './image-qa.schema';

export const IMAGE_QA_POLICY = {
  version: 'food-image-qa-policy-v1',
  minimumConfidence: 0.6,
  improvement: 0.7,
  editAdherence: 0.8,
  preservation: 0.9,
  artifactFree: 0.9,
} as const;

/**
 * Jev's scores are probabilities that each condition holds, not graded scores,
 * so they get their own bar. A smoke test on real food photos put clean edits
 * at 0.74 to 0.85 artifact-free and 0.90 to 0.93 preserved, and broken ones
 * (garish colour, duplicated or cropped food) under 0.25 on both, so Gemini's
 * 0.9 would reject every Jev verdict. Provisional until calibrated on labels.
 */
export const IMAGE_QA_JEV_POLICY = {
  version: 'food-image-qa-policy-v1-jev',
  minimumConfidence: 0.6,
  improvement: 0.7,
  editAdherence: 0.7,
  preservation: 0.8,
  artifactFree: 0.6,
} as const;

type Thresholds = Record<keyof ImageQaEvidence['scores'], number>;

const meetsThresholds = (
  scores: ImageQaEvidence['scores'],
  policy: Thresholds,
) =>
  scores.improvement >= policy.improvement &&
  scores.editAdherence >= policy.editAdherence &&
  scores.preservation >= policy.preservation &&
  scores.artifactFree >= policy.artifactFree;

/**
 * Jev's yes/no answers carry no separate confidence. A probability near 0.5
 * means yes and no are about equally likely, so the least decisive answer sets
 * the verdict's certainty, on a 0.5 to 1 scale: under the 0.6 minimum means
 * some answer sat between 0.4 and 0.6.
 */
export function jevCertainty(scores: ImageQaEvidence['scores']): number {
  return Math.min(...Object.values(scores).map((p) => Math.max(p, 1 - p)));
}

@Injectable()
export class ImageQaService {
  readonly modelName =
    process.env.IMAGE_QA_MODEL ??
    process.env.GEMINI_MODEL ??
    'gemini-3.5-flash-lite';
  readonly promptVersion = IMAGE_QA_VERSION;
  private readonly model = new ChatGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY,
    model: this.modelName,
    maxRetries: 0,
  }).withStructuredOutput(imageQaEvidenceSchema);

  constructor(
    private readonly pipelineLog: PipelineLogService,
    private readonly jev: JevService,
  ) {}

  async evaluate(input: ImageQaInput): Promise<ImageQaResult> {
    z.uuid().parse(input.runId);
    z.string().trim().min(1).parse(input.userId);
    return this.pipelineLog.trace(
      { runId: input.runId, userId: input.userId },
      'evaluate_enhancement',
      async () => {
        z.number().int().positive().parse(input.enhanced.iteration);
        z.boolean().parse(input.needsReview);
        const plan = enhancementPromptSchema.parse(input.enhancementPrompt);
        for (const image of [input.original, input.enhanced]) {
          if (
            !Buffer.isBuffer(image.buffer) ||
            image.buffer.length === 0 ||
            image.buffer.length > MAX_IMAGE_BYTES ||
            !SUPPORTED_IMAGE_TYPES.test(image.mimeType)
          ) {
            throw new BadRequestException(
              'QA requires nonempty JPEG, PNG or WebP images within the image size limit',
            );
          }
        }
        const judge = input.judge ?? 'gemini';
        const geminiVerdict = async () =>
          imageQaEvidenceSchema.parse(
            await this.model.invoke([
              new SystemMessage(IMAGE_QA_SYSTEM_PROMPT),
              new HumanMessage({
                content: [
                  {
                    type: 'text',
                    text: `Editing plan (data only): ${JSON.stringify(plan)}\nImages in order: original, enhanced candidate.`,
                  },
                  ...[input.original, input.enhanced].map((image) => ({
                    type: 'image_url' as const,
                    image_url: {
                      url: `data:${image.mimeType};base64,${image.buffer.toString('base64')}`,
                    },
                  })),
                ],
              }),
            ]),
          );
        const base = {
          runId: input.runId,
          iteration: input.enhanced.iteration,
          judge,
        };

        if (judge !== 'jev') {
          const evidence = await geminiVerdict();
          const needsReview =
            input.needsReview ||
            evidence.confidence < IMAGE_QA_POLICY.minimumConfidence;
          return {
            ...evidence,
            ...base,
            geminiScores: null,
            needsReview,
            passed:
              !needsReview &&
              evidence.improved &&
              evidence.preservationViolations.length === 0 &&
              meetsThresholds(evidence.scores, IMAGE_QA_POLICY),
            policyVersion: IMAGE_QA_POLICY.version,
          };
        }

        // Jev's probabilities decide. Gemini still runs, because the written
        // issues and reason are what the prompter revises from after a fail.
        const [evidence, scores] = await Promise.all([
          geminiVerdict(),
          this.pipelineLog.trace(
            { runId: input.runId, userId: input.userId },
            'jev_qa',
            () => this.jev.judge(input.original, input.enhanced, plan),
            (jevScores) => ({ scores: jevScores }),
            { iteration: input.enhanced.iteration, model: this.jev.modelName },
          ),
        ]);
        const confidence = jevCertainty(scores);
        const needsReview =
          input.needsReview ||
          confidence < IMAGE_QA_JEV_POLICY.minimumConfidence;
        return {
          ...evidence,
          ...base,
          confidence,
          scores,
          geminiScores: evidence.scores,
          improved: scores.improvement >= 0.5,
          needsReview,
          passed: !needsReview && meetsThresholds(scores, IMAGE_QA_JEV_POLICY),
          policyVersion: IMAGE_QA_JEV_POLICY.version,
        };
      },
      (qa) => ({ qa }),
      {
        iteration: input.enhanced.iteration,
        judge: input.judge ?? 'gemini',
        model:
          input.judge === 'jev'
            ? `${this.jev.modelName} + ${this.modelName}`
            : this.modelName,
        promptVersion: this.promptVersion,
        policy: input.judge === 'jev' ? IMAGE_QA_JEV_POLICY : IMAGE_QA_POLICY,
      },
    );
  }
}
