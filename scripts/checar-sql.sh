#!/usr/bin/env sh
# Confere todas as consultas SQL do código contra o banco local (docker compose --profile dev), sem executá-las.
set -e
cd "$(dirname "$0")/.."
U=$(docker compose exec -T db printenv POSTGRES_USER)
D=$(docker compose exec -T db printenv POSTGRES_DB)
python3 -I scripts/checar-sql.py docker compose exec -T db psql -q -U "$U" -d "$D"
