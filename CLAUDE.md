# Regras para quem desenvolve no back do Atrupe

Este repositório é público. Tudo o que entra nele fica visível para qualquer pessoa.

## Como uma mudança chega ao homolog

O homolog é publicado pelo `dev`. Quem colabora leva o trabalho ao `dev` por PR, e o merge publica o homolog sozinho.

1. **Crie uma branch a partir do `dev` atualizado:** `git fetch origin` e `git switch -c <assunto> origin/dev`.
2. **Antes de abrir o PR, rode as mesmas checagens da CI:**
   - Tipos: `node node_modules/typescript/bin/tsc --noEmit`.
   - ESLint, com o Prettier, só nos arquivos alterados: `node node_modules/eslint/bin/eslint.js <arquivos>`. Nunca `npm run lint`, que varre a árvore toda com `--fix`.
   - Testes afetados: `node node_modules/jest/bin/jest.js --findRelatedTests <arquivos .ts alterados>`.
     - Rota nova ou mudada: rode também `src/core/auth/abac/permission-coverage.spec.ts`, que o `--findRelatedTests` não pega.
     - Na CI rodam todos os testes.
   - `schema.prisma` alterado: a migration vai no mesmo PR. A CI compara as migrations com o schema (job `migrate-diff`) e barra o schema sem migration.
   - Migration nova: ela precisa continuar legível e gravável pelo `main`, porque o beta grava no banco da produção, que o `main` também usa. Confira com `git fetch origin main` e `node scripts/check-beta-compat.mjs origin/main`.
3. **Abra o PR para o `dev`:** `gh pr create --base dev`. As checagens obrigatórias são:
   - `build-and-test`: build, tipos, ESLint nos arquivos do PR e todos os testes;
   - `migrate-diff`;
   - `beta-compat`.
4. **Com tudo verde, faça o merge:** `gh pr merge <número> --merge --delete-branch`.
   - Se o PR mexe num arquivo listado em `.github/CODEOWNERS`, o merge espera a aprovação do dono da conta.
5. **Acompanhe a publicação.** O merge dispara o "CI/CD Pipeline" do `dev`: imagem, backup do banco do homolog, migrations, deploy e smoke test.
   - Veja com `gh run list --branch dev --limit 1` e `gh run watch <id>`.
   - Se algo quebrar, corrija com outro PR.

## O que quem colabora não faz

- **`main` e `beta` só avançam pelo dono da conta.** O GitHub recusa o push de qualquer outra conta. O push do `beta` publica no banco da produção.
- **Não abra PR para o `main` nem para o `beta`.**
- **Nada fora do repositório e da sua máquina.** O deploy é só da CI. Isso quer dizer:
  - nada de `ssh`, `scp` ou `docker` em máquina remota;
  - nada de `psql`, nem do Prisma apontando para um banco que não seja o local;
  - nada da CLI da Vercel ou da AWS.
- **Segredos:** não leia, não crie e não commite arquivos `.env*` com valores. Só o `.env.example`, sem valores, é versionado.
- **Não rode `npm run update:permissions`.** Ele regrava os cargos de todas as empresas.
- **Arquivos do `.github/CODEOWNERS`:** workflows, Dockerfile, `docker-stack.*.yml`, scripts de deploy, linha de base do schema e guardas de permissão só mudam combinando antes com o dono da conta.
  - Isso inclui a lista de rotas livres do `permission-coverage.spec.ts`: uma rota sem permissão é uma decisão dele.

## Para o Claude de quem colabora

Copie `.github/claude/settings.colaborador.json` para `.claude/settings.local.json` neste repositório. Esse arquivo recusa os comandos acima antes de rodar.

O GitHub recusa de qualquer forma o que esta conta não pode fazer. O arquivo só evita a tentativa.
