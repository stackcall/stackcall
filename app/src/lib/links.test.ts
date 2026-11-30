import { partesComLinks } from './links';

test('splits text and https links, leaving sentence punctuation out of the link', () => {
  expect(partesComLinks('veja https://fivestack.gg/partida/12. bora?')).toEqual([
    { texto: 'veja ' }, { texto: 'https://fivestack.gg/partida/12', link: 'https://fivestack.gg/partida/12' }, { texto: '. bora?' },
  ]);
  expect(partesComLinks('(https://a.com/x?y=1)')).toEqual([{ texto: '(' }, { texto: 'https://a.com/x?y=1', link: 'https://a.com/x?y=1' }, { texto: ')' }]);
});

test('only https opens: javascript:, http and look-alikes stay text', () => {
  for (const t of ['javascript:alert(1)', 'http://a.com', 'data:text/html,oi', 'xhttps://a.com', 'https://']) {
    expect(partesComLinks(t).some((p) => p.link)).toBe(false);
  }
  expect(partesComLinks('oi')).toEqual([{ texto: 'oi' }]);
  expect(partesComLinks('')).toEqual([]);
});
