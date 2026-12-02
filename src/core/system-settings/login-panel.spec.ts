import { BadRequestException } from '@nestjs/common';
import { EMPTY_LOGIN_PANEL, loginPanelOf } from './login-panel';
import { SystemSettingsService } from './system-settings.service';

const natal = {
  eyebrow: 'Boas festas',
  title: 'Um ótimo fim de ano',
  text: 'Obrigado por estar com a gente.',
  icon: '🎄',
  image: null,
  link: null,
  from: '2026-12-15',
  until: '2027-01-06',
};

describe('o quadro da tela de entrada', () => {
  it('sem nada salvo, imagem padrão e nenhum aviso', () => {
    expect(loginPanelOf(null)).toEqual(EMPTY_LOGIN_PANEL);
    expect(loginPanelOf('lixo')).toEqual(EMPTY_LOGIN_PANEL);
  });

  it('guarda a imagem com a posição e o texto alternativo', () => {
    expect(
      loginPanelOf({
        image: { url: 'https://cdn.x/a.jpg', position: 'top', alt: ' Natal ' },
        notices: [],
      }).image,
    ).toEqual({ url: 'https://cdn.x/a.jpg', position: 'top', alt: 'Natal' });
  });

  it('imagem sem https volta à padrão; posição desconhecida vira centro', () => {
    expect(
      loginPanelOf({ image: { url: 'http://x/a.jpg' }, notices: [] }).image,
    ).toBeNull();
    expect(
      loginPanelOf({ image: { url: 'https://x/a.jpg', position: 'lado' } })
        .image?.position,
    ).toBe('center');
  });

  it('descarta o aviso sem título ou com datas erradas', () => {
    const panel = loginPanelOf({
      image: null,
      notices: [
        natal,
        { ...natal, title: '  ' },
        { ...natal, from: '15/12/2026' },
        { ...natal, from: '2027-02-01', until: '2027-01-01' },
      ],
    });
    expect(panel.notices).toEqual([natal]);
  });

  it('o link só vale com texto e endereço https', () => {
    const [semTexto, certo] = loginPanelOf({
      notices: [
        { ...natal, link: { label: '', href: 'https://atrupe.com.br' } },
        {
          ...natal,
          link: { label: 'Saiba mais', href: 'https://atrupe.com.br' },
        },
      ],
    }).notices;
    expect(semTexto.link).toBeNull();
    expect(certo.link).toEqual({
      label: 'Saiba mais',
      href: 'https://atrupe.com.br',
    });
  });
});

describe('SystemSettingsService: tela de entrada', () => {
  const make = () => {
    const prisma = {
      systemSetting: { findUnique: jest.fn(), upsert: jest.fn() },
    };
    return { service: new SystemSettingsService(prisma as any), prisma };
  };

  it('lê o que foi salvo', async () => {
    const { service, prisma } = make();
    prisma.systemSetting.findUnique.mockResolvedValue({
      key: 'login_panel',
      value: { image: null, notices: [natal] },
    });
    await expect(service.getLoginPanel()).resolves.toEqual({
      image: null,
      notices: [natal],
    });
  });

  it('salva na chave login_panel', async () => {
    const { service, prisma } = make();
    const saved = await service.updateLoginPanel({
      image: { url: 'https://cdn.x/a.jpg', position: 'bottom' },
      notices: [natal],
    });
    expect(saved.image).toEqual({
      url: 'https://cdn.x/a.jpg',
      position: 'bottom',
      alt: null,
    });
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith({
      where: { key: 'login_panel' },
      update: { value: saved },
      create: { key: 'login_panel', value: saved },
    });
  });

  it('recusa o aviso que termina antes de começar', async () => {
    const { service, prisma } = make();
    await expect(
      service.updateLoginPanel({
        image: null,
        notices: [{ ...natal, from: '2027-02-01', until: '2027-01-01' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();
  });
});
