import { configuredPolicy, decide, fitPolicy } from './quality-calibration';

const keep = {
  decision: 'KEEP' as const,
  confidence: 0.9,
  scores: { overall: 7 },
};
describe('Gemini gate calibration', () => {
  it('defaults to original, rejects typos and applies an inclusive threshold', () => {
    expect(configuredPolicy('')).toBe('original');
    expect(() => configuredPolicy('always')).toThrow();
    expect(decide(keep, 'original')).toBe('KEEP');
    expect(decide(keep, 'overall-7')).toBe('ENHANCE');
    expect(decide({ ...keep, scores: { overall: 7.5 } }, 'overall-7')).toBe(
      'KEEP',
    );
  });
  it('leaves holds and existing edits alone', () => {
    expect(decide({ ...keep, confidence: 0.59 }, 'overall-8')).toBe('KEEP');
    expect(
      decide(
        { ...keep, decision: 'ENHANCE', scores: { overall: 9 } },
        'overall-8',
      ),
    ).toBe('ENHANCE');
  });
  it('prefers the least intervention on a tie', () => {
    expect(fitPolicy([])).toBe('original');
    expect(
      fitPolicy([
        { ...keep, human: 'KEEP' },
        { ...keep, human: 'ENHANCE' },
      ]),
    ).toBe('original');
    expect(fitPolicy([{ ...keep, human: 'ENHANCE' }])).toBe('overall-7');
  });
});
