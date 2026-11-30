import { evaluatePresets } from './presets';
import type { Trial } from './sidecar';

const base = { codec: 'av1' as const, uploadMbps: 100, sourceHeight: 1080, encoding: {} };

test('recommends the largest open preset up to 1080p60 and locks 1440p and 4K', () => {
  const cards = evaluatePresets(base);
  const open = cards.filter((c) => !c.locked).map((c) => c.id);
  expect(open).toEqual(['720p30', '1080p30', '1080p60']);
  expect(cards.find((c) => c.recommended)?.id).toBe('1080p60');
  expect(cards.find((c) => c.id === '4k60')?.reason).toMatch(/reserva/);
});

const nativeTrials: Trial[] = [
  { resolution: '720p', target_fps: 30 },
  { resolution: '1080p', target_fps: 30 },
  { resolution: '1080p', target_fps: 60 },
  { resolution: '1440p', target_fps: 60 },
].map((preset) => ({
  ...preset, encoder: 'av1_nvenc', ok: true, fps: preset.target_fps, encoder_load_percent: 70,
}));

test('unlocks AV1 through 1440p60 at 26.4 Mbps when the source and GPU support it', () => {
  const cards = evaluatePresets({ ...base, sourceHeight: 1440, uploadMbps: 26.4, trials: nativeTrials });
  expect(cards.filter((c) => !c.locked).map((c) => c.id)).toEqual(['720p30', '1080p30', '1080p60', '1440p60']);
  expect(cards.find((c) => c.recommended)?.id).toBe('1080p60');
});

test('native mode does not lock by source size: the core scales to the chosen resolution', () => {
  // Parsec puts the screen at 1366×768; CS2 runs at 1280×960. 1080p must stay available.
  const cards = evaluatePresets({ ...base, sourceHeight: 768, sourceWidth: 1366, uploadMbps: 26.4, trials: nativeTrials });
  expect(cards.find((c) => c.id === '1080p60')?.locked).toBe(false);
  expect(cards.every((c) => !/linhas|largura/.test(c.reason ?? ''))).toBe(true);
});

test('only unlocks 720p30 at 5 Mbps and reports the chosen codec requirement', () => {
  const cards = evaluatePresets({ ...base, uploadMbps: 5, trials: nativeTrials });
  expect(cards.filter((c) => !c.locked).map((c) => c.id)).toEqual(['720p30']);
  expect(cards[1].reason).toMatch(/\(5,0 Mb\/s\).*pede cerca de 7,8 Mb\/s/);
  expect(cards[1].short).toBe('Pede 9,8 Mb/s · seu upload 5,0');
});

test('locks by source size and by encoder', () => {
  const cards = evaluatePresets({ ...base, sourceHeight: 800, encoding: { '720p30': { supported: true, smooth: false } } });
  expect(cards[0].reason).toMatch(/não segura/);
  expect(cards[1].reason).toMatch(/800 linhas/);
  expect(cards.some((c) => c.recommended)).toBe(false);
});

test('unknown upload does not lock', () => {
  expect(evaluatePresets({ ...base, uploadMbps: null }).find((c) => c.recommended)?.id).toBe('1080p60');
});

test('unlocks native 4K only when throughput, encoder load and upload pass', () => {
  const trial = { encoder: 'av1_nvenc', resolution: '4k', target_fps: 60, ok: true, fps: 75, encoder_load_percent: 80 };
  const input = { ...base, sourceHeight: 2160, uploadMbps: 47.3 as number | null, trials: [trial] };
  const card = (overrides: Partial<typeof input>) =>
    evaluatePresets({ ...input, ...overrides }).find((preset) => preset.id === '4k60')!;
  expect(card({}).locked).toBe(false);
  expect(card({ uploadMbps: 47.2 }).locked).toBe(true);
  expect(card({ uploadMbps: null }).locked).toBe(true);
  expect(card({ trials: [{ ...trial, fps: 56 }] }).locked).toBe(true);
  expect(card({ trials: [{ ...trial, encoder_load_percent: 81 }] }).locked).toBe(true);
});

test('RTX-class GPU with good upload unlocks 4K30 on a 4K screen and keeps the reason of each lock', () => {
  const trials: Trial[] = (['720p', '1080p', '1440p', '4k'] as const).flatMap((resolution) => [30, 60].map((target_fps) => ({
    encoder: 'av1_nvenc', resolution, target_fps, ok: true, fps: target_fps, encoder_load_percent: resolution === '4k' && target_fps === 60 ? 92 : 50,
  })));
  const cards = evaluatePresets({ ...base, sourceHeight: 2160, sourceWidth: 3840, uploadMbps: 50, trials });
  expect(cards.find((c) => c.id === '4k30')?.locked).toBe(false);
  expect(cards.find((c) => c.id === '4k60')?.short).toBe('Placa acima de 80% de carga');
  expect(evaluatePresets({ ...base, sourceHeight: 2160, sourceWidth: 3840, uploadMbps: 15, trials }).find((c) => c.id === '4k30')?.short)
    .toBe('Pede 30,4 Mb/s · seu upload 15,0');
});

test('native: AV1 that passed only at 720p does not hide H.264 1080p60; each preset keeps its own codec', () => {
  const trials: Trial[] = [
    { resolution: '720p', target_fps: 30, encoder: 'av1_nvenc' },
    { resolution: '720p', target_fps: 30, encoder: 'h264_nvenc' },
    { resolution: '1080p', target_fps: 60, encoder: 'h264_nvenc' },
  ].map((t) => ({ ...t, ok: true, fps: t.target_fps, encoder_load_percent: 60 }));
  const cards = evaluatePresets({ ...base, codec: 'av1', uploadMbps: 30, trials });
  const porId = Object.fromEntries(cards.map((c) => [c.id, c]));
  expect(porId['720p30']).toMatchObject({ locked: false, codec: 'av1' });
  expect(porId['1080p60']).toMatchObject({ locked: false, codec: 'h264', trial: { encoder: 'h264_nvenc' } });
  // Locked in both: the reason is the preferred codec's.
  expect(porId['1080p30']).toMatchObject({ locked: true, codec: 'av1' });
  expect(porId['1080p30'].reason).toMatch(/AV1/);
  expect(cards.find((c) => c.recommended)?.id).toBe('1080p60');
});

test('native: the upload check uses the codec of each preset', () => {
  const trials: Trial[] = [{ resolution: '1080p', target_fps: 60, encoder: 'h264_nvenc', ok: true, fps: 60, encoder_load_percent: 50 }];
  // H.264 1080p60 asks 12 * 1.5 + 0.3 = 18.3 Mb/s with headroom: 22 Mb/s * 0.8 = 17.6 is not enough.
  const curto = evaluatePresets({ ...base, uploadMbps: 22, trials }).find((c) => c.id === '1080p60')!;
  // The GPU holds it in H.264, so the reason is the upload, not "the GPU cannot encode AV1".
  expect(curto).toMatchObject({ locked: true, codec: 'h264' });
  expect(curto.reason).toMatch(/upload/);
  expect(evaluatePresets({ ...base, uploadMbps: 23, trials }).find((c) => c.id === '1080p60')).toMatchObject({ locked: false, codec: 'h264' });
});

test('the WebView2 fallback keeps a single codec', () => {
  expect(evaluatePresets({ ...base, codec: 'h264' }).every((c) => c.codec === 'h264')).toBe(true);
});
