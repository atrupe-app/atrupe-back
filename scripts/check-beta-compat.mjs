#!/usr/bin/env node
/**
 * A regra das migrações enquanto a versão beta existir (plano de 02/12/2026,
 * docs/planos/publicacao-start/plano-beta-start-2026-12-02.md, seção 2.4).
 *
 * O beta roda no banco da produção, com a versão de hoje (o `main`) no ar.
 * Toda migração que o beta aplica precisa continuar legível e gravável pelo
 * código do `main`. Este script compara as migrações que o `main` ainda não
 * tem com o `schema.prisma` dele e barra:
 *
 * - apagar ou renomear uma tabela ou coluna que o `main` conhece;
 * - trocar o tipo de uma coluna que o `main` conhece;
 * - tornar obrigatória uma coluna que o `main` deixa vazia, ou tirar o valor
 *   padrão de que ele depende;
 * - coluna obrigatória sem valor padrão numa tabela que o `main` conhece (o
 *   `main` não a preenche, e a gravação dele falha);
 * - valor novo num enum que o `main` conhece. O Prisma do `main` dá erro ao
 *   ler um valor que não conhece: o valor só entra depois de uma ponte que o
 *   tenha;
 * - renomear ou apagar um enum que o `main` conhece, ou um valor dele;
 * - apagar a chave primária ou uma chave única de uma tabela do `main`.
 *
 * Só avisa (não barra): DELETE e TRUNCATE em tabela do `main`, e apagar
 * índice ou restrição que não seja chave.
 *
 * Uso: node scripts/check-beta-compat.mjs [ref-do-main]   (padrão: origin/main)
 * Sai com 1 quando há violação, e 2 quando não consegue ler o `main`.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SCALARS = new Set([
  'String',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'Boolean',
  'DateTime',
  'Json',
  'Bytes',
]);

// ---------------------------------------------------------------------------
// O schema.prisma do main: tabelas, colunas e enums como o banco os chama
// ---------------------------------------------------------------------------

/** Remove os comentários de uma linha do schema (fora de aspas). */
function stripSchemaComment(line) {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') inString = !inString;
    if (!inString && ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

export function parseSchema(text) {
  const blocks = [];
  const lines = text.split(/\r?\n/).map(stripSchemaComment);
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!current) {
      const open = line.match(/^(model|enum|view)\s+(\w+)\s*\{/);
      if (open) current = { kind: open[1], name: open[2], body: [] };
      continue;
    }
    if (line === '}') {
      blocks.push(current);
      current = null;
      continue;
    }
    if (line) current.body.push(line);
  }

  const enumNames = new Set(
    blocks.filter((b) => b.kind === 'enum').map((b) => b.name),
  );
  const tables = new Map(); // nome no banco (minúsculo) -> { name, columns }
  const enums = new Map(); // nome no banco (minúsculo) -> { name, values }

  for (const block of blocks) {
    const mapped = block.body
      .map((l) => l.match(/^@@map\(\s*"([^"]+)"\s*\)/))
      .find(Boolean);
    const dbName = mapped ? mapped[1] : block.name;

    if (block.kind === 'enum') {
      const values = new Set();
      for (const l of block.body) {
        if (l.startsWith('@@')) continue;
        const m = l.match(/^(\w+)(?:\s+@map\(\s*"([^"]+)"\s*\))?/);
        if (m) values.add(m[2] ?? m[1]);
      }
      enums.set(dbName.toLowerCase(), { name: dbName, values });
      continue;
    }

    if (block.kind !== 'model') continue;
    const columns = new Map(); // coluna (minúsculo) -> { name, optional, hasDefault }
    for (const l of block.body) {
      if (l.startsWith('@@')) continue;
      const m = l.match(/^(\w+)\s+([\w.]+(?:\([^)]*\))?)(\[\])?(\?)?/);
      if (!m) continue;
      const [, field, type, list, optional] = m;
      const baseType = type.replace(/^Unsupported\(.*\)$/, 'Unsupported');
      const isColumn =
        SCALARS.has(baseType) ||
        baseType === 'Unsupported' ||
        enumNames.has(baseType);
      if (!isColumn) continue; // campo de relação: não é coluna
      const mapCol = l.match(/@map\(\s*"([^"]+)"\s*\)/);
      const name = mapCol ? mapCol[1] : field;
      columns.set(name.toLowerCase(), {
        name,
        optional: Boolean(optional) || Boolean(list),
        hasDefault: /@default\(/.test(l) || /@updatedAt\b/.test(l),
      });
    }
    tables.set(dbName.toLowerCase(), { name: dbName, columns });
  }

  return { tables, enums };
}

// ---------------------------------------------------------------------------
// O SQL das migrações
// ---------------------------------------------------------------------------

/** Tira os comentários e divide em comandos pelo `;` fora de aspas. */
export function splitSql(sql) {
  const out = [];
  let buf = '';
  let i = 0;
  let quote = null; // ' ou "
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (quote) {
      buf += ch;
      if (ch === quote) {
        if (next === quote) {
          buf += next;
          i += 2;
          continue;
        }
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      buf += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    if (ch === ';') {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  if (buf.trim()) out.push(buf.trim());
  // Um bloco DO $$ ... $$ é dividido também: os comandos de dentro aparecem
  // como pedaços e são conferidos como os outros.
  return out.map((s) => s.replace(/\s+/g, ' '));
}

/** Divide por vírgula fora de parênteses e aspas (ações de um ALTER TABLE). */
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let buf = '';
  for (const ch of text) {
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[\w$]+)`;
const QUALIFIED = String.raw`(?:${IDENT}\s*\.\s*)?${IDENT}`;

/** "public"."tabela" -> tabela (sem aspas, minúsculo para comparar). */
function ident(raw) {
  const last = raw.split(/\s*\.\s*(?=(?:"|[\w$]))/).pop();
  return last.replace(/^"|"$/g, '').replace(/""/g, '"');
}
const key = (raw) => ident(raw).toLowerCase();

// ---------------------------------------------------------------------------
// A conferência
// ---------------------------------------------------------------------------

/**
 * Confere as migrações (em ordem) contra o schema do main.
 * @param {{ tables: Map, enums: Map }} main
 * @param {{ name: string, sql: string }[]} migrations
 */
export function checkMigrations(main, migrations) {
  const violations = [];
  const warnings = [];
  // Colunas novas em tabelas do main: { notNull, hasDefault, where }
  const newColumns = new Map();
  const droppedKeys = new Map(); // nome do índice/restrição -> where
  const createdNames = new Set();

  const isMainTable = (t) => main.tables.has(key(t));
  const mainColumn = (t, c) => main.tables.get(key(t))?.columns.get(key(c));
  const tableName = (t) => main.tables.get(key(t))?.name ?? ident(t);

  for (const migration of migrations) {
    for (const stmt of splitSql(migration.sql)) {
      const where = `${migration.name}: ${stmt.slice(0, 160)}`;
      const push = (list, message) =>
        list.push({
          migration: migration.name,
          message,
          statement: stmt.slice(0, 300),
        });

      // --- enums ---
      let m = stmt.match(
        new RegExp(
          String.raw`ALTER TYPE (${QUALIFIED}) ADD VALUE (?:IF NOT EXISTS )?'((?:[^']|'')*)'`,
          'i',
        ),
      );
      if (m) {
        const en = main.enums.get(key(m[1]));
        const value = m[2].replace(/''/g, "'");
        if (en && !en.values.has(value)) {
          push(
            violations,
            `valor novo "${value}" no enum ${en.name}, que o main conhece: entra só depois de uma ponte com esse valor`,
          );
        }
        continue;
      }
      m = stmt.match(
        new RegExp(
          String.raw`ALTER TYPE (${QUALIFIED}) RENAME (VALUE|TO)\b`,
          'i',
        ),
      );
      if (m && main.enums.has(key(m[1]))) {
        push(
          violations,
          `renomeia ${m[2].toUpperCase() === 'TO' ? 'o enum' : 'um valor do enum'} ${main.enums.get(key(m[1])).name}, que o main conhece`,
        );
        continue;
      }
      m = stmt.match(
        new RegExp(
          String.raw`DROP TYPE (?:IF EXISTS )?(${QUALIFIED}(?:\s*,\s*${QUALIFIED})*)`,
          'i',
        ),
      );
      if (m) {
        for (const t of splitTopLevel(m[1])) {
          if (main.enums.has(key(t)))
            push(
              violations,
              `apaga o enum ${main.enums.get(key(t)).name}, que o main conhece`,
            );
        }
        continue;
      }

      // --- tabelas ---
      m = stmt.match(
        new RegExp(
          String.raw`DROP TABLE (?:IF EXISTS )?(${QUALIFIED}(?:\s*,\s*${QUALIFIED})*)`,
          'i',
        ),
      );
      if (m) {
        for (const t of splitTopLevel(m[1])) {
          if (isMainTable(t))
            push(violations, `apaga a tabela ${tableName(t)}, que o main usa`);
        }
        continue;
      }
      m = stmt.match(
        new RegExp(
          String.raw`(?:DELETE FROM|TRUNCATE(?: TABLE)?) (?:ONLY )?(${QUALIFIED})`,
          'i',
        ),
      );
      if (m && isMainTable(m[1])) {
        push(
          warnings,
          `apaga linhas de ${tableName(m[1])}: confira se o main não depende delas`,
        );
      }

      // --- índices ---
      m = stmt.match(
        new RegExp(
          String.raw`DROP INDEX (?:CONCURRENTLY )?(?:IF EXISTS )?(${QUALIFIED})`,
          'i',
        ),
      );
      if (m) {
        const name = ident(m[1]);
        if (
          /_(key|pkey)$/i.test(name) &&
          [...main.tables.keys()].some((t) =>
            name.toLowerCase().startsWith(`${t}_`),
          )
        ) {
          droppedKeys.set(name.toLowerCase(), where);
        } else if (
          [...main.tables.keys()].some((t) =>
            name.toLowerCase().startsWith(`${t}_`),
          )
        ) {
          push(warnings, `apaga o índice ${name}`);
        }
        continue;
      }
      m = stmt.match(
        new RegExp(
          String.raw`CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?(${IDENT})`,
          'i',
        ),
      );
      if (m) {
        createdNames.add(ident(m[1]).toLowerCase());
        continue;
      }

      // --- ALTER TABLE ---
      m = stmt.match(
        new RegExp(
          String.raw`ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${QUALIFIED}) (.*)$`,
          'i',
        ),
      );
      if (!m) continue;
      const table = m[1];
      const actions = m[2];
      if (!isMainTable(table)) continue; // tabela nova: o main não a lê
      const tname = tableName(table);

      if (/^RENAME TO\b/i.test(actions)) {
        push(violations, `renomeia a tabela ${tname}, que o main usa`);
        continue;
      }
      const ren = actions.match(
        new RegExp(String.raw`^RENAME (?:COLUMN )?(${IDENT}) TO`, 'i'),
      );
      if (ren) {
        if (/^RENAME CONSTRAINT/i.test(actions)) continue;
        if (mainColumn(table, ren[1]))
          push(
            violations,
            `renomeia a coluna ${tname}.${ident(ren[1])}, que o main usa`,
          );
        continue;
      }

      for (const action of splitTopLevel(actions)) {
        let a = action.match(
          new RegExp(
            String.raw`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?(${IDENT}) (.*)$`,
            'i',
          ),
        );
        if (
          a &&
          !/^ADD (CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i.test(action)
        ) {
          const col = ident(a[1]);
          const def = a[2];
          newColumns.set(`${tname}.${col}`.toLowerCase(), {
            table: tname,
            column: col,
            migration: migration.name,
            statement: stmt.slice(0, 300),
            notNull: /\bNOT NULL\b/i.test(def) || /\bPRIMARY KEY\b/i.test(def),
            hasDefault:
              /\bDEFAULT\b/i.test(def) ||
              /\b(BIG|SMALL)?SERIAL\b/i.test(def) ||
              /\bGENERATED\b/i.test(def),
          });
          continue;
        }
        a = action.match(
          new RegExp(String.raw`^ADD CONSTRAINT (${IDENT})`, 'i'),
        );
        if (a) {
          createdNames.add(ident(a[1]).toLowerCase());
          continue;
        }
        a = action.match(
          new RegExp(
            String.raw`^DROP (?:COLUMN )?(?:IF EXISTS )?(${IDENT})`,
            'i',
          ),
        );
        if (a && !/^DROP (CONSTRAINT|DEFAULT|NOT NULL)\b/i.test(action)) {
          const col = ident(a[1]);
          if (mainColumn(table, col))
            push(violations, `apaga a coluna ${tname}.${col}, que o main usa`);
          newColumns.delete(`${tname}.${col}`.toLowerCase());
          continue;
        }
        a = action.match(
          new RegExp(
            String.raw`^DROP CONSTRAINT (?:IF EXISTS )?(${IDENT})`,
            'i',
          ),
        );
        if (a) {
          const name = ident(a[1]);
          if (/_(key|pkey)$/i.test(name))
            droppedKeys.set(name.toLowerCase(), where);
          else if (!/_fkey$/i.test(name))
            push(warnings, `apaga a restrição ${name} de ${tname}`);
          continue;
        }
        a = action.match(
          new RegExp(String.raw`^ALTER (?:COLUMN )?(${IDENT}) (.*)$`, 'i'),
        );
        if (!a) continue;
        const col = ident(a[1]);
        const change = a[2];
        const known = mainColumn(table, col);
        const added = newColumns.get(`${tname}.${col}`.toLowerCase());
        if (/^(SET DATA )?TYPE\b/i.test(change)) {
          if (known)
            push(
              violations,
              `troca o tipo da coluna ${tname}.${col}, que o main usa`,
            );
        } else if (/^SET NOT NULL\b/i.test(change)) {
          if (known?.optional)
            push(
              violations,
              `torna obrigatória a coluna ${tname}.${col}, que o main deixa vazia`,
            );
          if (added) added.notNull = true;
        } else if (/^DROP NOT NULL\b/i.test(change)) {
          if (added) added.notNull = false;
        } else if (/^DROP DEFAULT\b/i.test(change)) {
          if (known && known.hasDefault && !known.optional) {
            push(
              violations,
              `tira o valor padrão da coluna ${tname}.${col}, de que o main depende ao gravar`,
            );
          }
          if (added) added.hasDefault = false;
        } else if (/^SET DEFAULT\b/i.test(change)) {
          if (added) added.hasDefault = true;
        }
      }
    }
  }

  for (const c of newColumns.values()) {
    if (c.notNull && !c.hasDefault) {
      violations.push({
        migration: c.migration,
        message: `coluna obrigatória sem valor padrão ${c.table}.${c.column}: a gravação do main não a preenche`,
        statement: c.statement,
      });
    }
  }
  for (const [name, where] of droppedKeys) {
    if (createdNames.has(name)) continue; // recriada com o mesmo nome
    violations.push({
      migration: where.split(':')[0],
      message: `apaga a chave ${name} de uma tabela do main, sem recriá-la`,
      statement: where,
    });
  }

  return { violations, warnings };
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function main() {
  const ref = process.argv[2] || 'origin/main';
  const dir = 'prisma/migrations';
  let schemaText;
  let mainMigrations;
  try {
    schemaText = git(['show', `${ref}:prisma/schema.prisma`]);
    mainMigrations = new Set(
      git(['ls-tree', '--name-only', `${ref}:${dir}`])
        .split(/\r?\n/)
        .filter(Boolean),
    );
  } catch (error) {
    console.error(
      `Não consegui ler o ${ref} (schema.prisma e migrações): ${error.message}`,
    );
    process.exit(2);
  }

  const pending = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !mainMigrations.has(d.name))
    .map((d) => d.name)
    .sort()
    .filter((name) => existsSync(join(dir, name, 'migration.sql')))
    .map((name) => ({
      name,
      sql: readFileSync(join(dir, name, 'migration.sql'), 'utf8'),
    }));

  const schema = parseSchema(schemaText);
  const { violations, warnings } = checkMigrations(schema, pending);
  const ci = process.env.GITHUB_ACTIONS === 'true';

  console.log(
    `Compatibilidade com ${ref}: ${pending.length} migrações que o main não tem, ` +
      `contra ${schema.tables.size} tabelas e ${schema.enums.size} enums do schema dele.`,
  );
  for (const w of warnings) {
    console.log(
      `${ci ? '::warning title=Beta: confira::' : 'AVISO '}${w.migration}: ${w.message}`,
    );
  }
  for (const v of violations) {
    console.log(
      `${ci ? '::error title=Beta: migração incompatível com o main::' : 'BARRA '}${v.migration}: ${v.message}`,
    );
    console.log(`    ${v.statement}`);
  }
  if (violations.length) {
    console.log(
      `\n${violations.length} violação(ões). O beta divide o banco com a produção: ` +
        'a migração precisa continuar legível e gravável pelo main (seção 2.4 do plano do beta).',
    );
    process.exit(1);
  }
  console.log(
    `Nenhuma violação${warnings.length ? ` (${warnings.length} aviso(s) acima)` : ''}.`,
  );
}

const invokedDirectly =
  process.argv[1] &&
  import.meta.url.endsWith(
    process.argv[1].replace(/\\/g, '/').split('/').pop(),
  );
if (invokedDirectly) main();
