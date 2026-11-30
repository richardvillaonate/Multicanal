#!/usr/bin/env bash
# Repite la suite completa de pruebas N veces (por defecto 10) para comprobar que el resultado es siempre el mismo.
# Cada corrida usa una base de datos y un Redis nuevos (entorno desechable): no toca tus datos.
#
#   bash scripts/repetir-pruebas.sh        # 10 corridas
#   bash scripts/repetir-pruebas.sh 25     # 25 corridas
#
# Termina con código 0 solo si TODAS las corridas pasan completas y con el mismo número de pruebas.
set -uo pipefail
cd "$(dirname "$0")/.."

N="${1:-10}"
case "$N" in '' | *[!0-9]*) echo "Uso: bash scripts/repetir-pruebas.sh [corridas]"; exit 2 ;; esac
[ "$N" -ge 1 ] || { echo "Las corridas deben ser 1 o más."; exit 2; }

# Un proyecto de Docker propio por ejecución: así otra corrida de pruebas en paralelo (make test, otra terminal…) no
# comparte contenedores, base de datos ni imagen con esta y no puede contaminar el resultado.
PROJECT="mc-rep-$$"
COMPOSE=(docker compose -p "$PROJECT" -f docker-compose.test.yml)
LOGS="${TMPDIR:-/tmp}"
trap '"${COMPOSE[@]}" down -v --rmi local >/dev/null 2>&1' EXIT INT TERM

echo "Construyendo la imagen de pruebas una sola vez…"
"${COMPOSE[@]}" build tests >/dev/null 2>&1 || { echo "✘ no se pudo construir la imagen de pruebas"; exit 2; }

pass=0
fail=0
totals=""
for i in $(seq 1 "$N"); do
  out=$("${COMPOSE[@]}" run --rm tests 2>&1)
  code=$?
  "${COMPOSE[@]}" down -v >/dev/null 2>&1
  tests=$(printf '%s\n' "$out" | grep -E "^Tests:" | tail -1 | sed 's/^Tests: *//')
  secs=$(printf '%s\n' "$out" | grep -E "^Time:" | tail -1 | sed 's/^Time: *//')
  if [ "$code" -eq 0 ]; then
    pass=$((pass + 1)); mark="✔"
  else
    fail=$((fail + 1)); mark="✘"
    printf '%s\n' "$out" | grep -E "^\s+●" | sort -u | head -10 | sed 's/^/     /'
    printf '%s\n' "$out" > "$LOGS/multicanal-fallo-$PROJECT-$i.log"
    echo "     salida completa: $LOGS/multicanal-fallo-$PROJECT-$i.log"
  fi
  printf '%s corrida %*d de %d: %s (%s)\n' "$mark" "${#N}" "$i" "$N" "${tests:-sin resumen}" "${secs:-—}"
  totals="$totals${tests%%,*}"$'\n'
done

distinct=$(printf '%s' "$totals" | sort -u | grep -c .)
echo
echo "Resumen: $pass de $N corridas pasaron, $fail fallaron."
[ "$distinct" -le 1 ] || echo "⚠ el número de pruebas ejecutadas no fue el mismo en todas las corridas."
[ "$fail" -eq 0 ] && [ "$distinct" -le 1 ]
