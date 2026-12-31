-- Férias: a provisão passa a ser só o terço (1/12 do salário ÷ 3), com o
-- INSS da empresa e o FGTS, como no legado (30/12/2026). Antes eram 1/12, o
-- mesmo valor do 13º. As linhas já gravadas dos colaboradores CLT são
-- refeitas aqui; as novas nascem certas pelo cálculo do servidor.
UPDATE "payroll_setup" AS ps
SET "increase" = v."value",
    "amount" = v."value"
FROM (
  SELECT line."id",
         ROUND(
           (e."baseSalary"::numeric / 36)
           * (1 + (COALESCE(ie."rate", 20) + COALESCE(fg."rate", 8))::numeric / 100)
         )::integer AS "value"
  FROM "payroll_setup" line
  JOIN "payroll_template" t
    ON t."id" = line."templateId" AND t."systemKey" = 'VACATION'
  JOIN "employees" e ON e."id" = line."employeeId"
  LEFT JOIN "payroll_template" ie
    ON ie."companyId" = t."companyId" AND ie."systemKey" = 'INSS_EMPLOYER'
  LEFT JOIN "payroll_template" fg
    ON fg."companyId" = t."companyId" AND fg."systemKey" = 'FGTS'
  WHERE e."contract" = 'CLT'
    AND e."baseSalary" > 0
    AND line."isSet" = true
) AS v
WHERE ps."id" = v."id";
