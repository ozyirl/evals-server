import sharp from 'sharp';
import { JevService, toJevImage } from './jev.service';

const jpeg = (width: number, height: number) =>
  sharp({
    create: { width, height, channels: 3, background: '#884422' },
  })
    .jpeg()
    .toBuffer();

const size = async (buffer: Buffer) => {
  const { width, height, format } = await sharp(buffer).metadata();
  return { width, height, format };
};

describe('toJevImage', () => {
  it('shrinks a large image to fit 1568 px on the long side, as a JPEG', async () => {
    const out = await toJevImage({
      buffer: await jpeg(3136, 2000),
      mimeType: 'image/jpeg',
    });
    expect(await size(out)).toEqual({
      width: 1568,
      height: 1000,
      format: 'jpeg',
    });
  });

  it('enlarges a small image so its short side reaches 280 px', async () => {
    const out = await toJevImage({
      buffer: await jpeg(200, 100),
      mimeType: 'image/jpeg',
    });
    expect(await size(out)).toMatchObject({ width: 560, height: 280 });
  });

  it('converts WebP and PNG, which Jev does not read as given', async () => {
    const webp = await sharp(await jpeg(400, 400))
      .webp()
      .toBuffer();
    expect(
      (await size(await toJevImage({ buffer: webp, mimeType: 'image/webp' })))
        .format,
    ).toBe('jpeg');
  });

  it('applies EXIF orientation before measuring', async () => {
    const rotated = await sharp(await jpeg(600, 300))
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect(
      await size(await toJevImage({ buffer: rotated, mimeType: 'image/jpeg' })),
    ).toMatchObject({ width: 300, height: 600 });
  });

  it('rejects a strip too thin to fit both limits', async () => {
    await expect(
      toJevImage({ buffer: await jpeg(3000, 100), mimeType: 'image/jpeg' }),
    ).rejects.toThrow('too narrow');
  });
});

describe('JevService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  const image = async () => ({
    buffer: await jpeg(400, 300),
    mimeType: 'image/jpeg',
  });

  beforeEach(() => {
    process.env.TYPESAFE_API_KEY = 'test-key';
    global.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockReset();
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const reply = (answers: Record<string, unknown>, status = 200) =>
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ answers }), { status }),
    );

  it('asks one choice question for the gate and reads its distribution', async () => {
    reply({
      decision: {
        type: 'choice',
        choice: 'KEEP',
        confidence: 0.8,
        probabilities: { ENHANCE: 0.1, KEEP: 0.9 },
      },
    });
    const gate = await new JevService().decide(await image());

    expect(gate).toEqual({
      decision: 'KEEP',
      confidence: 0.8,
      probabilities: { ENHANCE: 0.1, KEEP: 0.9 },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer test-key',
      'TypeSafe-Danger-Zone-Images': 'true',
    });
    const body = JSON.parse(init.body);
    expect(body.state).toEqual({ photo: '<photo>' });
    expect(body.assets['<photo>']).toMatchObject({
      type: 'image',
      format: 'jpg',
    });
    expect(Object.keys(body.questions.decision.criteria)).toEqual([
      'ENHANCE',
      'KEEP',
    ]);
  });

  it('asks four yes/no questions for QA over both images and the plan', async () => {
    reply({
      improvement: { type: 'noul', noul: 0.9 },
      editAdherence: { type: 'noul', noul: 0.8 },
      preservation: { type: 'noul', noul: 0.95 },
      artifactFree: { type: 'noul', noul: 0.7 },
    });
    const scores = await new JevService().judge(await image(), await image(), {
      prompt: 'Brighten',
      edits: [{ issue: 'dark', instruction: 'Lift shadows', priority: 'high' }],
      preserve: ['The dish'],
      negativePrompt: 'No new food',
    });

    expect(scores).toEqual({
      improvement: 0.9,
      editAdherence: 0.8,
      preservation: 0.95,
      artifactFree: 0.7,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(Object.keys(body.assets)).toEqual(['<original>', '<candidate>']);
    expect(body.state.plan).toEqual({
      edits: ['Lift shadows'],
      preserve: ['The dish'],
      avoid: 'No new food',
    });
    expect(
      Object.values(body.questions).every(
        (question: { type: string }) => question.type === 'noul',
      ),
    ).toBe(true);
  });

  it('surfaces an API error with its status', async () => {
    fetchMock.mockResolvedValue(new Response('bad image', { status: 400 }));
    await expect(new JevService().decide(await image())).rejects.toThrow(
      'Jev responded 400: bad image',
    );
  });

  it('refuses to call out without a key', async () => {
    delete process.env.TYPESAFE_API_KEY;
    const service = new JevService();
    expect(service.configured).toBe(false);
    await expect(service.decide(await image())).rejects.toThrow(
      'TYPESAFE_API_KEY',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
