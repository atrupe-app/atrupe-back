#!/usr/bin/env python3
"""Confere o .env.beta antes do deploy da versão beta (job deploy-beta da CI).

A API do beta roda sobre o banco da produção (plano de 02/12/2026). Sem
BETA_CHANNEL=true, ela recusaria justamente as empresas do beta; sem
SCHEDULED_JOBS_ENABLED=false, as rotinas agendadas rodariam em dobro no banco
da produção. Imprime o nome do banco do DATABASE_URL, que o backup usa.

Uso: python3 scripts/beta-env-check.py /home/ubuntu/atrupe-back/.env.beta
"""
import importlib.util
import sys
from pathlib import Path
from urllib.parse import urlparse

REQUIRED = {"BETA_CHANNEL": "true", "SCHEDULED_JOBS_ENABLED": "false"}


def load_parse_env():
    # O mesmo leitor que monta a pilha (scripts/prepare-stack.py).
    path = Path(__file__).with_name("prepare-stack.py")
    spec = importlib.util.spec_from_file_location("prepare_stack", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.parse_env


def main() -> int:
    if len(sys.argv) != 2:
        print("Uso: beta-env-check.py <arquivo .env.beta>", file=sys.stderr)
        return 1
    env_path = Path(sys.argv[1])
    if not env_path.is_file():
        print(f"{env_path} não existe.", file=sys.stderr)
        return 1

    env = load_parse_env()(env_path)
    wrong = [
        f"{key}={value}"
        for key, value in REQUIRED.items()
        if env.get(key, "").strip().lower() != value
    ]
    if wrong:
        print(f"O .env.beta precisa de {' e '.join(wrong)}.", file=sys.stderr)
        return 1

    name = urlparse(env.get("DATABASE_URL", "")).path.lstrip("/")
    if not name:
        print("O DATABASE_URL do .env.beta não tem o nome do banco.", file=sys.stderr)
        return 1

    print(name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
