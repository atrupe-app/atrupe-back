/**
 * Relatório de produtos vendidos: uma linha por produto e unidade comercial.
 *
 * O mesmo produto pode sair como peça medida (m², m, kg…) numa venda e como
 * unidade montada em outra. Somar as duas não significaria nada, então cada
 * combinação produto + unidade vira uma linha.
 */
export interface ProductSoldItem {
  /** Nulo no material de venda direta e no item montado na hora */
  productId: string | null;
  /** Produto, Material ou Item montado */
  type: string;
  name: string;
  quantity: number;
  /** Unidade comercial, a mesma que vai na NF-e: M2, UN, M, KG… */
  unit: string;
  value: number;
  /**
   * O custo gravado nas vendas e o que sobra (01/01/2027): só com a base de
   * custos no plano e a permissão do resultado da venda
   */
  cost?: number;
  result?: number;
  /**
   * Quanto da venda está sem custo conhecido (02/01/2027): a tela mostra um
   * traço no custo que não se sabe e avisa o valor. Vem junto com o custo
   */
  unknownCostValue?: number;
}

export interface ProductsSoldResponse {
  products: ProductSoldItem[];
  totalValue: number;
  totalCost?: number;
  totalResult?: number;
  totalUnknownCostValue?: number;
}
