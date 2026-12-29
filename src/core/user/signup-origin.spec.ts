import {
  NO_ORIGIN_FILTER,
  mailOriginData,
  originFilter,
  originForAdmin,
  originFromLegacyParams,
  sanitizeOrigin,
  sanitizeOriginPair,
} from './signup-origin';

const visita = {
  source: 'Google',
  medium: 'CPC',
  campaign: 'Teste Grátis Dez',
  content: 'anuncio-a',
  term: 'sistema para gráfica',
  landing: 'https://www.atrupe.com.br/planos?utm_source=google#topo',
  referrer: 'Google.com',
  click_ids: { gclid: 'abc123', fbclid: '' },
  ts: '2026-12-17T12:00:00-03:00',
};

describe('origem do cadastro', () => {
  it('guarda a visita conferida, com a página de entrada sem parâmetros', () => {
    expect(sanitizeOrigin(visita)).toEqual({
      source: 'google',
      medium: 'cpc',
      campaign: 'Teste Grátis Dez',
      content: 'anuncio-a',
      term: 'sistema para gráfica',
      landing: 'https://www.atrupe.com.br/planos',
      referrer: 'google.com',
      click_ids: { gclid: 'abc123' },
      ts: '2026-12-17T15:00:00.000Z',
    });
  });

  it('corta o tamanho e tira marcação e caracteres de controle', () => {
    const origem = sanitizeOrigin({
      source: '<script>alert(1)</script>',
      campaign: 'x'.repeat(5000),
      term: 'a\u0000b\nc',
      landing: 'javascript:alert(1)',
      click_ids: { gclid: 'y'.repeat(5000), 'chave ruim': 'z', __proto__: 'w' },
      ts: 'ontem',
    });
    expect(origem.source).toBe('script alert(1) /script');
    expect(origem.campaign).toHaveLength(150);
    expect(origem.term).toBe('a b c');
    expect(origem.landing).toBe('');
    expect(origem.click_ids.gclid).toHaveLength(300);
    expect(Object.keys(origem.click_ids)).toEqual(['gclid']);
    expect(origem.ts).toBe('');
  });

  it('limita a quantidade de códigos de clique', () => {
    const ids = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`id${i}`, 'v']),
    );
    const origem = sanitizeOrigin({ source: 'meta', click_ids: ids });
    expect(Object.keys(origem.click_ids)).toHaveLength(10);
  });

  it('sem fonte, o código de clique ou o site de origem dizem de onde veio', () => {
    expect(sanitizeOrigin({ click_ids: { gbraid: '1' } }).source).toBe(
      'google',
    );
    expect(sanitizeOrigin({ click_ids: { fbclid: '1' } }).source).toBe('meta');
    expect(sanitizeOrigin({ click_ids: { oppref: '1' } }).source).toBe(
      'chatgpt',
    );
    expect(sanitizeOrigin({ referrer: 'bing.com' }).source).toBe('bing.com');
  });

  it('o que não é uma visita vira origem vazia, sem erro', () => {
    for (const estranho of [null, undefined, 'texto', 7, [], {}, { ts: 'x' }]) {
      expect(sanitizeOrigin(estranho)).toBeNull();
      expect(sanitizeOriginPair(estranho)).toBeNull();
    }
    expect(sanitizeOriginPair({ first: 'x', last: [] })).toBeNull();
    expect(
      sanitizeOriginPair({ last: { source: 'a'.repeat(9000) } }),
    ).toBeNull();
  });

  it('com um cookie só, ele vale pelas duas visitas', () => {
    const par = sanitizeOriginPair({ last: { source: 'direto' } });
    expect(par.first).toEqual(par.last);
    expect(par.last.source).toBe('direto');
  });

  it('a fonte e a campanha da visita mais recente vão para o filtro', () => {
    const par = sanitizeOriginPair({
      first: { source: 'google', campaign: 'marca' },
      last: { source: 'whatsapp_leo', medium: 'atendimento' },
    });
    expect(mailOriginData(par)).toMatchObject({
      originSource: 'whatsapp_leo',
      originCampaign: null,
      originFirst: expect.objectContaining({ source: 'google' }),
    });
  });

  it('os parâmetros do link do cadastro servem de reserva', () => {
    expect(
      originFromLegacyParams({
        utm: { utm_source: 'Meta', utm_campaign: 'dez' },
        gclid: 'g1',
      }).last,
    ).toMatchObject({
      source: 'meta',
      campaign: 'dez',
      click_ids: { gclid: 'g1' },
    });
    expect(originFromLegacyParams({})).toBeNull();
    expect(originFromLegacyParams({ utm: 'x' })).toBeNull();
  });

  it('a tela do Super Admin recebe o conteúdo já limpo', () => {
    expect(
      originForAdmin({ source: null, campaign: null, first: null, last: null }),
    ).toBeNull();
    const origem = originForAdmin({
      source: '<b>google</b>',
      campaign: null,
      first: { source: '<i>x</i>' },
      last: null,
    });
    expect(origem.source).toBe('b google /b');
    expect(origem.first.source).toBe('i x /i');
  });

  it('o filtro aceita a fonte ou "sem origem"', () => {
    expect(originFilter(undefined)).toBeUndefined();
    expect(originFilter('  ')).toBeUndefined();
    expect(originFilter('Google')).toBe('google');
    expect(originFilter(NO_ORIGIN_FILTER)).toBeNull();
  });
});
