-- Cadastro e entrada com Google e Microsoft (Maicol, 17/12/2026). Só
-- acrescenta: a identidade do provedor por usuário e a data em que a pessoa
-- criou a senha.

CREATE TYPE "IdentityProvider" AS ENUM ('GOOGLE', 'MICROSOFT');

CREATE TABLE "user_identities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "IdentityProvider" NOT NULL,
    "subject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" TIMESTAMP(3),

    CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_identities_provider_subject_key" ON "user_identities"("provider", "subject");
CREATE INDEX "user_identities_userId_idx" ON "user_identities"("userId");

ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Nulo = a conta nasceu pelo provedor e ainda não tem senha. As contas de
-- hoje têm todas a senha que a pessoa criou: recebem a data do cadastro.
ALTER TABLE "users" ADD COLUMN "passwordSetAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;
UPDATE "users" SET "passwordSetAt" = "createdAt";
