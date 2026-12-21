import { groupAffinityProblem, modeKey } from './group-affinity';

const print = (name: string) => ({ name, unit: 'UN' });
const machine = (id: string, ...setups: string[]) => ({
  id,
  name: `Máquina ${id}`,
  setups: setups.map(print),
});

describe('afinidade do grupo de bens', () => {
  it('o primeiro bem do grupo entra sempre', () => {
    expect(groupAffinityProblem(machine('a', 'Print colorido'), [])).toBeNull();
  });

  it('veículos, sem configuração, se agrupam', () => {
    expect(
      groupAffinityProblem(machine('gol'), [machine('fiorino')]),
    ).toBeNull();
  });

  it('a impressora só preta entra no grupo das coloridas e pretas', () => {
    const group = [
      machine('1', 'Print colorido', 'Print preto'),
      machine('2', 'Print colorido', 'Print preto'),
    ];
    expect(groupAffinityProblem(machine('3', 'Print preto'), group)).toBeNull();
  });

  it('a colorida entra no grupo que só tinha a preta', () => {
    expect(
      groupAffinityProblem(machine('1', 'Print colorido', 'Print preto'), [
        machine('3', 'Print preto'),
      ]),
    ).toBeNull();
  });

  it('o nome do modo não depende de acento nem de maiúscula', () => {
    expect(modeKey('  Print  Colorido ')).toBe(modeKey('print colorido'));
    expect(
      groupAffinityProblem(machine('2', 'print preto'), [
        machine('1', 'Print Preto'),
      ]),
    ).toBeNull();
  });

  it('máquina sem configuração não entra no grupo que trabalha por modos', () => {
    expect(
      groupAffinityProblem(machine('x'), [machine('1', 'Print colorido')]),
    ).toMatch(/não tem nenhuma/);
  });

  it('máquina com configuração não entra no grupo de bens sem configuração', () => {
    expect(
      groupAffinityProblem(machine('1', 'Print colorido'), [machine('gol')]),
    ).toMatch(/Só se agrupam bens que trabalham do mesmo jeito/);
  });

  it('modos com nomes diferentes não se agrupam', () => {
    expect(
      groupAffinityProblem(machine('2', '4 passes', '8 passes'), [
        machine('1', '4 passes', '6 passes'),
      ]),
    ).toMatch(/não trabalha do mesmo jeito/);
  });

  it('o mesmo modo com outra unidade não se agrupa', () => {
    expect(
      groupAffinityProblem(
        {
          id: '2',
          name: 'Solvente 2',
          setups: [{ name: '4 passes', unit: 'HR' }],
        },
        [
          {
            id: '1',
            name: 'Solvente 1',
            setups: [{ name: '4 passes', unit: 'M2' }],
          },
        ],
      ),
    ).toMatch(/outra unidade/);
  });

  it('o próprio bem não conta entre os outros', () => {
    const one = machine('1', 'Print colorido');
    expect(groupAffinityProblem(one, [one])).toBeNull();
  });
});
