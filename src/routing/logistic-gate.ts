import type { ImageQualityAssessment } from '../image-quality/image-quality.service';
import type { GateDefect } from '../jev/jev.service';
import type { Call } from './quality-calibration';

const qualityKeys = [
  'lighting',
  'sharpness',
  'composition',
  'background',
  'color',
  'overall',
] as const;
const defectKeys: GateDefect[] = [
  'blurry',
  'low_res',
  'dark',
  'overexposed',
  'dull_colour',
  'cluttered',
  'badly_framed',
];
export type GateFeatures = Pick<
  ImageQualityAssessment,
  'scores' | 'confidence'
> & { defects?: Record<GateDefect, number> };
export interface GateWeights {
  joint: boolean;
  mean: number[];
  scale: number[];
  weights: number[];
  intercept: number;
}
function features(row: GateFeatures, joint: boolean) {
  const x = [...qualityKeys.map((key) => row.scores[key]), row.confidence];
  if (joint) x.push(...defectKeys.map((key) => row.defects?.[key]));
  if (!x.every(Number.isFinite)) throw Error('Missing or invalid gate feature');
  return x;
}
function standardize(x: number[], model: GateWeights) {
  return x.map((value, j) => (value - model.mean[j]) / model.scale[j]);
}
function probability(x: number[], model: GateWeights) {
  const z = x.reduce(
    (sum, v, j) => sum + v * model.weights[j],
    model.intercept,
  );
  return 1 / (1 + Math.exp(-z));
}
/** Fixed regularization. Training data alone defines the normalization. */
export function fitLogistic(
  rows: readonly (GateFeatures & { human: Call })[],
  joint = false,
): GateWeights {
  const n = rows.length;
  if (!n || !rows.every((r) => r.human === 'KEEP' || r.human === 'ENHANCE'))
    throw Error('Labeled training data required');
  const data = rows.map((r) => features(r, joint));
  const mean = data[0].map((_, j) => data.reduce((s, x) => s + x[j], 0) / n);
  const scale = mean.map(
    (m, j) => Math.sqrt(data.reduce((s, x) => s + (x[j] - m) ** 2, 0) / n) || 1,
  );
  const weights = mean.map(() => 0);
  const model = { joint, mean, scale, weights, intercept: 0 };
  const xs = data.map((x) => standardize(x, model));
  for (let step = 0; step < 800; step++) {
    const grad = weights.map((v) => 0.05 * v);
    let bias = 0;
    for (const [i, x] of xs.entries()) {
      const error =
        (probability(x, model) - Number(rows[i].human === 'ENHANCE')) / n;
      bias += error;
      for (let j = 0; j < x.length; j++) grad[j] += x[j] * error;
    }
    model.intercept -= 0.2 * bias;
    for (let j = 0; j < weights.length; j++) weights[j] -= 0.2 * grad[j];
  }
  return model;
}
export function predictLogistic(row: GateFeatures, model: GateWeights): Call {
  const p = probability(standardize(features(row, model.joint), model), model);
  if (!Number.isFinite(p)) throw Error('Invalid model weights');
  return p >= 0.5 ? 'ENHANCE' : 'KEEP';
}
