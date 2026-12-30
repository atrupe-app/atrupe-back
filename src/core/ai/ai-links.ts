/**
 * O endereço de cada registro nas telas do Atrupe, para a resposta do
 * assistente virar um link (15/12/2026). O servidor monta o endereço a partir
 * do id que ele mesmo leu: o modelo só repete o que a ferramenta devolveu, e
 * o front só abre caminho interno.
 */
export const aiLinks = {
  quotation: (id: string) => `/vendas/orcamentos/${id}`,
  order: (id: string) => `/vendas/ordens-de-servico/${id}`,
  client: (id: string) => `/cadastros/clientes/${id}`,
  clientFinancial: (id: string) => `/cadastros/clientes/${id}/financeiro`,
  supplier: (id: string) => `/cadastros/fornecedores/${id}`,
  supplierFinancial: (id: string) => `/cadastros/fornecedores/${id}/financeiro`,
};

/** O link de uma nota: a O.S. de origem ou, sem ela, o orçamento. */
export const fiscalDocumentUrl = (note: {
  orderId?: string | null;
  quotationId?: string | null;
}) =>
  note.orderId
    ? aiLinks.order(note.orderId)
    : note.quotationId
      ? aiLinks.quotation(note.quotationId)
      : undefined;
