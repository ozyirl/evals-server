import { ImageQualityService } from './image-quality.service';
const invoke = jest.fn();
jest.mock('@langchain/google-genai', () => ({
  ChatGoogleGenerativeAI: jest
    .fn()
    .mockImplementation(() => ({ withStructuredOutput: () => ({ invoke }) })),
}));
it('keeps the original prompt by default and puts human references before the target', async () => {
  const service = new ImageQualityService();
  const target = Buffer.from('target');
  await service.assessImage(target, 'image/jpeg');
  await service.assessImage(target, 'image/jpeg', [
    { buffer: Buffer.from('ref'), mimeType: 'image/png', label: 'KEEP' },
  ]);
  const first = invoke.mock.calls[0][0][1].content;
  const second = invoke.mock.calls[1][0][1].content;
  expect(first).toHaveLength(1);
  expect(second[0].text).toContain('KEEP');
  expect(second[1].image_url.url).toContain('image/png');
  expect(second.at(-1)).toEqual(first[0]);
});
it('enables the explicit framing and retake criteria only on request', async () => {
  const old = process.env.IMAGE_QUALITY_PROMPT;
  try {
    process.env.IMAGE_QUALITY_PROMPT = 'framing-v2';
    const model = new ImageQualityService();
    await model.assessImage(Buffer.from('food'), 'image/jpeg');
    const prompt = invoke.mock.calls.at(-1)[0][0].content;
    for (const issue of [
      'low_light',
      'blur',
      'too_close',
      'too_far',
      'competing_dishes',
      'cropped_food',
      'retake_needed',
    ])
      expect(prompt).toContain(issue);
    expect(model.promptVersion).toBe('framing-v2');
  } finally {
    if (old === undefined) delete process.env.IMAGE_QUALITY_PROMPT;
    else process.env.IMAGE_QUALITY_PROMPT = old;
  }
});
