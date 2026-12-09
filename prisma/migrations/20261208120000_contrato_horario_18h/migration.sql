-- O horário do atendimento humano na cláusula 6.2 do contrato (Maicol,
-- 08/12/2026): a equipe atende até as 18h, não até as 17h30. Vale para as
-- versões 1.1 e 1.2. A cláusula 14.5 permite atualizar horário e canais de
-- suporte sem aditivo, porque não muda direitos nem obrigações. Só troca onde
-- o texto antigo ainda está: rodar de novo não faz nada.
UPDATE "contracts"
SET "contentUrl" = REPLACE(
  "contentUrl",
  'das 8h às 12h e das 13h30 às 17h30.',
  'das 8h às 12h e das 13h30 às 18h.'
)
WHERE "name" IN (
    'Contrato de Licença de Uso e Assinatura — versão 1.1',
    'Contrato de Licença de Uso e Assinatura — versão 1.2'
  )
  AND "contentUrl" LIKE '%das 8h às 12h e das 13h30 às 17h30.%';
