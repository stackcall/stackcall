import { deBase64url, erroPasskey, nomePasskey, opcoesCriacao, opcoesUso, paraBase64url } from './passkey';

test('base64url round trip keeps every byte', () => {
  const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63]);
  const texto = paraBase64url(bytes);
  expect(texto).not.toMatch(/[+/=]/);
  expect(new Uint8Array(deBase64url(texto))).toEqual(bytes);
});

test('webauthn-rs options become browser options, with nulls dropped', () => {
  const criar = opcoesCriacao({ publicKey: {
    challenge: 'AQID', rp: { id: 'galera.test', name: 'Galera' }, user: { id: 'BAU', name: 'san', displayName: 'San' },
    excludeCredentials: [{ type: 'public-key', id: 'Bgc' }], authenticatorSelection: { residentKey: 'required', authenticatorAttachment: null },
  } });
  expect(new Uint8Array(criar.challenge as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  expect(new Uint8Array(criar.user.id as ArrayBuffer)).toEqual(new Uint8Array([4, 5]));
  expect(new Uint8Array(criar.excludeCredentials![0].id as ArrayBuffer)).toEqual(new Uint8Array([6, 7]));
  expect(criar.authenticatorSelection).toEqual({ residentKey: 'required' });
  const usar = opcoesUso({ publicKey: { challenge: 'AQID', userVerification: 'required' } });
  expect(usar.allowCredentials).toBeUndefined();
  expect(usar.userVerification).toBe('required');
});

test('browser errors become a reason; closing the prompt is not an error', () => {
  const erro = (name: string) => erroPasskey(Object.assign(new Error('x'), { name }));
  expect(erro('NotAllowedError')).toMatchObject({ motivo: 'cancelada', message: expect.stringContaining('não foi concluída') });
  expect(erro('InvalidStateError').motivo).toBe('ja-existe');
  expect(erro('NotSupportedError').motivo).toBe('sem-bloqueio');
  expect(erro('SecurityError').motivo).toBe('dominio');
  expect(erro('TypeError').message).toMatch(/usuário e senha/);
});

test('default passkey name says system and browser', () => {
  expect(nomePasskey('Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/130 Safari/537')).toBe('Windows · Chrome');
  expect(nomePasskey('Mozilla/5.0 (iPhone; CPU iPhone OS 18) AppleWebKit Version/18 Safari/604')).toBe('iPhone · Safari');
});
