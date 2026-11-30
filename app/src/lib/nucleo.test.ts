// replay_microfone calls run one after another: an old open never lands after a newer close.

const mock = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mock.invoke }));

test('a slow open finishes before the close that came after it starts', async () => {
  const { replay } = await import('./nucleo');
  const ordem: string[] = [];
  let soltar: () => void = () => undefined;
  mock.invoke.mockImplementationOnce(async () => {
    ordem.push('abre');
    await new Promise<void>((r) => { soltar = r; });
    ordem.push('abriu');
  }).mockImplementationOnce(async () => { ordem.push('fecha'); });
  const abre = replay.microfone(true, 'Headset');
  const fecha = replay.microfone(false);
  await Promise.resolve();
  expect(ordem).toEqual(['abre']);
  soltar();
  await Promise.all([abre, fecha]);
  expect(ordem).toEqual(['abre', 'abriu', 'fecha']);
  expect(mock.invoke.mock.calls).toEqual([
    ['replay_microfone', { ativo: true, dispositivo: 'Headset' }],
    ['replay_microfone', { ativo: false }],
  ]);
});

test('a failed call does not block the next one', async () => {
  const { replay } = await import('./nucleo');
  mock.invoke.mockReset();
  mock.invoke.mockRejectedValueOnce(new Error('núcleo fora')).mockResolvedValueOnce(undefined);
  await expect(replay.microfone(true, 'Headset')).rejects.toThrow('núcleo fora');
  await expect(replay.microfone(false)).resolves.toBeUndefined();
});
