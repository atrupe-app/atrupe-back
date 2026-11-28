/**
 * Os modelos padrão do contrato de locação (LC-15, área 14): nascem na
 * primeira vez que a empresa abre o contrato, e ela edita as cláusulas.
 */
export type ContractClause = { title: string; text: string };
export type ContractModelSeed = { name: string; clauses: ContractClause[] };

export const DEFAULT_CONTRACT_MODELS: ContractModelSeed[] = [
  {
    name: 'Outdoor e painéis',
    clauses: [
      {
        title: 'Objeto',
        text: 'A LOCADORA cede à LOCATÁRIA o espaço publicitário descrito neste contrato, pelo período e pelo valor aqui indicados, para a veiculação de mensagem publicitária de responsabilidade da LOCATÁRIA.',
      },
      {
        title: 'Arte e veiculação',
        text: 'A arte é entregue pela LOCATÁRIA na medida indicada, com até 5 dias úteis de antecedência. O conteúdo veiculado é de responsabilidade da LOCATÁRIA e respeita a legislação e as normas do CONAR.',
      },
      {
        title: 'Instalação e retirada',
        text: 'A instalação e a retirada do material são feitas pela LOCADORA, nas datas de início e de fim do período. A impressão do material, quando contratada, é cobrada à parte.',
      },
      {
        title: 'Danos e manutenção',
        text: 'A LOCADORA mantém a estrutura e a iluminação em condições de uso. Danos causados por vento, chuva ou terceiros são reparados pela LOCADORA em até 5 dias úteis, sem desconto no período.',
      },
      {
        title: 'Rescisão',
        text: 'A rescisão antes do fim do período, por iniciativa da LOCATÁRIA, obriga ao pagamento de multa de 30% sobre o valor do período restante.',
      },
      {
        title: 'Foro',
        text: 'Fica eleito o foro da comarca da LOCADORA para resolver as questões deste contrato.',
      },
    ],
  },
  {
    name: 'Eventos (estruturas e mobiliário)',
    clauses: [
      {
        title: 'Objeto',
        text: 'A LOCADORA aluga à LOCATÁRIA as peças relacionadas neste contrato, nas quantidades, no período e pelo valor aqui indicados.',
      },
      {
        title: 'Entrega e devolução',
        text: 'As peças são entregues e retiradas no endereço do evento, com conferência das quantidades e do estado na entrega e na devolução, assinada pelas duas partes.',
      },
      {
        title: 'Uso e conservação',
        text: 'A LOCATÁRIA responde pelas peças do recebimento à devolução. Peças danificadas ou não devolvidas são cobradas pelo valor de reposição.',
      },
      {
        title: 'Atraso na devolução',
        text: 'Cada dia de atraso na devolução é cobrado pelo valor da diária de cada peça.',
      },
      {
        title: 'Rescisão',
        text: 'O cancelamento com menos de 48 horas do início obriga ao pagamento de 50% do valor contratado.',
      },
      {
        title: 'Foro',
        text: 'Fica eleito o foro da comarca da LOCADORA para resolver as questões deste contrato.',
      },
    ],
  },
];
