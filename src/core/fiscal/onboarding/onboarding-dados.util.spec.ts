import {
  conferirDadosDoCadastro,
  traduzirRecusaDoProvedor,
} from './onboarding-dados.util';

describe('conferirDadosDoCadastro', () => {
  const validos = {
    cnpj: '29.123.456/0001-03',
    uf: 'MG',
    codigoIbge: '3106200',
    cep: '31210-440',
  };

  it('aceita um cadastro completo e coerente', () => {
    expect(conferirDadosDoCadastro(validos)).toEqual([]);
  });

  it('acusa o CEP digitado no lugar do código IBGE (caso Gen Comunicação)', () => {
    const problemas = conferirDadosDoCadastro({
      ...validos,
      codigoIbge: '31210440',
    });

    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain('é o CEP');
  });

  it('acusa o código IBGE ausente', () => {
    const problemas = conferirDadosDoCadastro({ ...validos, codigoIbge: '' });
    expect(problemas[0]).toContain('Cód. IBGE');
  });

  it('acusa o código IBGE de outra UF', () => {
    const problemas = conferirDadosDoCadastro({
      ...validos,
      codigoIbge: '4205407', // Florianópolis, SC
    });

    expect(problemas[0]).toContain('não pertence a MG');
  });

  it('acusa CNPJ e CEP com a quantidade errada de dígitos', () => {
    const problemas = conferirDadosDoCadastro({
      ...validos,
      cnpj: '29123456',
      cep: '3121044',
    });

    expect(problemas).toHaveLength(2);
    expect(problemas[0]).toContain('CNPJ');
    expect(problemas[1]).toContain('CEP');
  });

  it('não exige CEP, que é opcional no cadastro', () => {
    expect(conferirDadosDoCadastro({ ...validos, cep: '' })).toEqual([]);
  });
});

describe('traduzirRecusaDoProvedor', () => {
  it('traduz a recusa do município para o nome do campo do formulário', () => {
    const recusa = traduzirRecusaDoProvedor(
      'Invoicy rejeitou o cadastro. Codigo 101: O Valor {  31210440} do campo [CadastroEmpresa/MunCodigo] é inválido. Valor esperado (Verifique tabela IBGE em http://www.ibge.gov.br).',
    );

    expect(recusa).toContain('Cód. IBGE');
    expect(recusa).toContain('31210440');
  });

  it('devolve a recusa inteira quando o campo não é conhecido', () => {
    const recusa = traduzirRecusaDoProvedor(
      'Invoicy rejeitou o cadastro. Codigo 999: Campo [CadastroEmpresa/CampoNovo] é inválido.',
    );

    expect(recusa).toContain('Codigo 999');
  });

  it('ignora falha que não é recusa de dado', () => {
    expect(traduzirRecusaDoProvedor('timeout of 60000ms exceeded')).toBeNull();
    expect(traduzirRecusaDoProvedor('')).toBeNull();
  });
});
