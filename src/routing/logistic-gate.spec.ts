import { fitLogistic, predictLogistic } from './logistic-gate';
const sample = (lighting: number, human: 'KEEP' | 'ENHANCE') => ({
  scores: {
    lighting,
    sharpness: 7,
    composition: 8,
    background: 7,
    color: 8,
    overall: 8,
  },
  confidence: 0.9,
  human,
});
const data = [
  sample(3, 'ENHANCE'),
  sample(4, 'ENHANCE'),
  sample(8, 'KEEP'),
  sample(9, 'KEEP'),
];
it('standardizes only training features and handles constant columns', () => {
  const m = fitLogistic(data);
  expect(m.mean[0]).toBe(6);
  expect(predictLogistic(sample(5, 'KEEP'), m)).toBe('ENHANCE');
  expect(predictLogistic(sample(7, 'ENHANCE'), m)).toBe('KEEP');
  expect(m.mean[0]).toBe(6);
});
it('fails closed on absent features and empty folds', () => {
  expect(() => fitLogistic(data, true)).toThrow();
  expect(() => fitLogistic([])).toThrow();
  expect(() =>
    predictLogistic(sample(NaN, 'KEEP'), fitLogistic(data)),
  ).toThrow();
});
