import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateSectorDto } from './create-sector.dto';

describe('CreateSectorDto', () => {
  const errorsOf = (body: Record<string, unknown>) =>
    validate(plainToInstance(CreateSectorDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('aceita o corpo da tela: etapa, natureza e como o setor vende', async () => {
    expect(
      await errorsOf({
        name: 'Router',
        icon: 'cnc',
        isProductionStage: true,
        nature: 'PRODUCTIVE',
        saleUnit: 'MACHINE_HOUR',
      }),
    ).toEqual([]);
  });

  it('recusa um jeito de vender desconhecido', async () => {
    const errors = await errorsOf({
      name: 'Router',
      icon: 'cnc',
      saleUnit: 'DIA',
    });
    expect(errors.map((error) => error.property)).toEqual(['saleUnit']);
  });
});
