import { fotoBase, guardarPerfilBase, lerPerfilBase } from './perfilBase';

beforeEach(() => localStorage.clear());

test('the base keeps the last name and photo; saving without a photo keeps the old one', async () => {
  expect(lerPerfilBase()).toBeNull();
  await guardarPerfilBase('bronze', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }));
  const base = lerPerfilBase()!;
  expect(base.nome).toBe('bronze');
  expect(base.avatar).toMatch(/^data:image\/webp;base64,/);
  await guardarPerfilBase('bronze 2');
  expect(lerPerfilBase()).toEqual({ nome: 'bronze 2', avatar: base.avatar });
  const blob = fotoBase(base.avatar!);
  expect(blob.type).toBe('image/webp');
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});
