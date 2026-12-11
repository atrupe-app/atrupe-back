/**
 * Os cargos que nascem com a empresa, já com o básico marcado (Maicol,
 * 01/12/2026). O cargo diz o que a pessoa pode ou não fazer, e a empresa
 * edita depois na tela de Cargos: aqui vai só o ponto de partida.
 *
 * - Cadastros de configuração (empresa, produtos, financeiro, vendas, fiscal,
 *   importações), custos e precificação ficam só com o administrador: nenhum
 *   cargo daqui os recebe (roles-base.spec.ts confere).
 * - Editar, criar e excluir já implicam ver (abac.service.ts).
 * - O recurso que o plano não tem não aparece, mesmo com a permissão marcada.
 * - Vale para a empresa criada daqui em diante. As que já existem ficam como
 *   a empresa deixou.
 */

const grant = (resource: string, ...actions: string[]) =>
  actions.map((action) => `${resource}:${action}`);

const VALUES = grant('values:values', 'view');

// Quem vende cadastra o cliente para fazer o orçamento
const CLIENT = grant('register:client', 'view', 'create', 'edit');

const VENDEDOR = [
  ...VALUES,
  ...grant('dashboard:sales', 'view'),
  ...grant('dashboard:quotations', 'view'),
  ...grant('sale:quotation', 'view', 'create', 'edit', 'export'),
  ...grant('sale:order', 'view'),
  ...CLIENT,
];

// O vendedor, mais as vendas da equipe toda, os rankings e os relatórios
const GERENTE_COMERCIAL = [
  ...VENDEDOR,
  ...grant('sale:quotation', 'delete'),
  ...grant('sale:other_quotation', 'view', 'edit'),
  ...grant('sale:order', 'edit', 'export'),
  ...grant('dashboard:rankings', 'view'),
  ...grant('dashboard:attention', 'view'),
  ...grant('reports:sales', 'view'),
  ...grant('reports:commission', 'view'),
];

// As contas do dia: pagar, receber e o caixa. Sem o fluxo, o resumo
// financeiro do painel nem os relatórios, que são os totais da empresa.
// "Valores" entra porque o Financeiro inteiro o exige
const AUXILIAR_FINANCEIRO = [
  ...VALUES,
  ...grant('dashboard:financial_tasks', 'view'),
  ...grant('financial:payable', 'view', 'create', 'edit'),
  ...grant('financial:receivable', 'view', 'create', 'edit'),
  ...grant('financial:cash_control', 'view', 'create', 'edit'),
  ...grant('register:supplier', 'view'),
  ...grant('register:client', 'view'),
];

// Quem produz: vê a ordem e marca as etapas na agenda de entrega
const PRODUCAO = [
  ...grant('dashboard:production', 'view'),
  ...grant('sale:order', 'view'),
  ...grant('production:delivery_schedule', 'view', 'edit'),
];

const GERENTE_DE_PRODUCAO = [
  ...grant('dashboard:production', 'view'),
  ...grant('dashboard:attention', 'view'),
  ...grant('sale:order', 'view', 'edit'),
  ...grant('production:delivery_schedule', 'view', 'edit'),
  ...grant('production:delivery_schedule_finish_all', 'edit'),
  ...grant('production:production', 'view', 'create', 'edit'),
  ...grant('production:time_entry', 'view', 'edit'),
  ...grant('production:productivity', 'view'),
  ...grant('production:vehicle_schedule', 'view', 'create', 'edit'),
];

// A visão da empresa inteira, sem os cadastros de configuração
const GERENTE_GERAL = Array.from(
  new Set([
    ...GERENTE_COMERCIAL,
    ...GERENTE_DE_PRODUCAO,
    ...grant('dashboard:financial', 'view'),
    ...grant('sale:quotation_result', 'view'),
    // O fluxo já mostra o a pagar e o a receber: as telas separadas são de
    // quem trabalha só com uma parte (Maicol, 11/12/2026)
    ...grant('financial:flow', 'view'),
    ...grant('financial:cash_control', 'view'),
    ...grant('reports:sector_result', 'view'),
    ...grant('reports:financial', 'view'),
    ...grant('reports:dfc', 'view'),
    ...grant('register:supplier', 'view'),
  ]),
);

// O balcão da gráfica rápida: orçamento, cliente e a frente de caixa
const ATENDENTE = [
  ...VALUES,
  ...grant('sale:quotation', 'view', 'create', 'edit'),
  ...grant('sale:order', 'view'),
  ...CLIENT,
  ...grant('financial:pdv', 'view', 'create', 'edit'),
];

const MOTORISTA = [
  ...grant('dashboard:production', 'view'),
  ...grant('sale:order', 'view'),
  ...grant('production:delivery_schedule', 'view'),
  ...grant('production:vehicle_schedule', 'view'),
];

export const BASE_ROLES: {
  name: string;
  permissions: string[];
  sectorName: string;
}[] = [
  {
    name: 'Auxiliar Financeiro',
    permissions: AUXILIAR_FINANCEIRO,
    sectorName: 'Administração',
  },
  {
    name: 'Gerente Geral',
    permissions: GERENTE_GERAL,
    sectorName: 'Administração',
  },
  {
    // Sem nada marcado: a empresa habilita o que fizer sentido
    name: 'Serviços Gerais',
    permissions: [],
    sectorName: 'Administração',
  },
  {
    name: 'Gerente Comercial',
    permissions: GERENTE_COMERCIAL,
    sectorName: 'Comercial',
  },
  {
    name: 'Vendedor',
    permissions: VENDEDOR,
    sectorName: 'Comercial',
  },
  {
    name: 'Aplicador',
    permissions: PRODUCAO,
    sectorName: 'Produção',
  },
  {
    name: 'Gerente de Produção',
    permissions: GERENTE_DE_PRODUCAO,
    sectorName: 'Produção',
  },
  {
    name: 'Acabamento',
    permissions: PRODUCAO,
    sectorName: 'Produção',
  },
  {
    name: 'Pintor',
    permissions: PRODUCAO,
    sectorName: 'Pintura',
  },
  {
    name: 'Montador',
    permissions: PRODUCAO,
    sectorName: 'Locação de Painéis',
  },
  {
    name: 'Marceneiro',
    permissions: PRODUCAO,
    sectorName: 'Marcenaria',
  },
  {
    name: 'Designer',
    permissions: PRODUCAO,
    sectorName: 'Criação',
  },
  {
    name: 'Instalador',
    permissions: PRODUCAO,
    sectorName: 'Instalação',
  },
  {
    name: 'Impressor',
    permissions: PRODUCAO,
    sectorName: 'Impressão',
  },
  {
    name: 'Serigrafo',
    permissions: PRODUCAO,
    sectorName: 'Serigrafia',
  },
  {
    name: 'Costureira',
    permissions: PRODUCAO,
    sectorName: 'Confecção',
  },
  {
    name: 'Motorista',
    permissions: MOTORISTA,
    sectorName: 'Frota',
  },
  {
    name: 'Serralheiro',
    permissions: PRODUCAO,
    sectorName: 'Serralheria',
  },
  {
    name: 'Atendente',
    permissions: ATENDENTE,
    sectorName: 'Gráfica Rápida',
  },
  {
    name: 'Operador CNC',
    permissions: PRODUCAO,
    sectorName: 'CNC',
  },
  {
    name: 'Super Admin',
    permissions: [],
    sectorName: 'Administração do Sistema',
  },
];
