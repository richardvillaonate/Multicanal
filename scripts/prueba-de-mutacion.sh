#!/usr/bin/env bash
# Prueba de mutación de la asignación única: estropea A PROPÓSITO el código que la garantiza y comprueba que las
# pruebas de concurrencia FALLAN. Si pasaran con el código roto, las pruebas no demostrarían nada.
#
#   bash scripts/prueba-de-mutacion.sh
#
# La asignación única tiene TRES capas independientes (ver docs/adr/0001):
#   capa 1  UPDATE de la llamada condicionado a status = 'RINGING'
#   capa 2  UPDATE del intento del agente condicionado a status = 'RINGING' (el ganador cancela los demás intentos)
#   capa 3  índice único parcial one_winner_per_call en la base de datos
# Quitar UNA sola capa no debe cambiar nada observable (por eso esa mutación «sobrevive» a propósito: es redundancia).
# Quitar las tres sí debe romper las pruebas. Cada mutación declara qué se espera.
#
# Modifica temporalmente backend/src (siempre se restaura con git, aunque lo interrumpas) y usa el entorno
# desechable de pruebas: no toca tus datos. Exige que esos archivos no tengan cambios sin guardar en git.
set -uo pipefail
cd "$(dirname "$0")/.."

DIST=backend/src/calls/distribution.service.ts
SCHEMA=backend/src/db/schema.ts
# proyecto de Docker propio: no comparte contenedores ni imagen con otras ejecuciones de pruebas
COMPOSE=(docker compose -p "mc-mut-$$" -f docker-compose.test.yml)

if ! git diff --quiet -- "$DIST" "$SCHEMA" || ! git diff --cached --quiet -- "$DIST" "$SCHEMA"; then
  echo "✘ $DIST o $SCHEMA tienen cambios sin guardar en git. Guárdalos (commit) y vuelve a ejecutar."
  exit 2
fi

restore() { git checkout -q -- "$DIST" "$SCHEMA"; "${COMPOSE[@]}" down -v --rmi local >/dev/null 2>&1; }
trap restore EXIT INT TERM

# --- textos exactos a quitar -----------------------------------------------------------------------------------------
L1_OLD="            WHERE id = \$1 AND status = 'RINGING'
        RETURNING provider_call_id AS \"providerCallId\","
L1_NEW="            WHERE id = \$1
        RETURNING provider_call_id AS \"providerCallId\","
L2_OLD="            WHERE call_id = \$1 AND agent_id = \$2 AND status = 'RINGING'\`,
          [callId, agentId],
        );
        if (!t.rowCount) throw new Abort('NOT_RINGING');"
L2_NEW="            WHERE call_id = \$1 AND agent_id = \$2\`,
          [callId, agentId],
        );
        if (!t.rowCount) throw new Abort('NOT_RINGING');"
L3_OLD="CREATE UNIQUE INDEX IF NOT EXISTS one_winner_per_call
  ON call_attempts (call_id) WHERE status = 'ACCEPTED';"
AG_OLD="WHERE id = \$1 AND status = 'AVAILABLE' RETURNING phone"
AG_NEW="WHERE id = \$1 RETURNING phone"

# mutate archivo viejo nuevo [archivo viejo nuevo ...]: cada texto debe aparecer exactamente una vez
mutate() {
  python3 -I - "$@" <<'PY'
import sys
args = sys.argv[1:]
for i in range(0, len(args), 3):
    path, old, new = args[i:i + 3]
    s = open(path, encoding="utf8").read()
    if s.count(old) != 1:
        sys.exit(f"no se encontró (o está repetido) el texto a mutar en {path}:\n{old}")
    open(path, "w", encoding="utf8").write(s.replace(old, new, 1))
PY
}

unexpected=0
detected=0
survived=0

# run_mutation <detectada|sobrevive> <nombre> <argumentos de mutate>
run_mutation() {
  local expect="$1" name="$2"; shift 2
  echo
  echo "── Mutación: $name"
  git checkout -q -- "$DIST" "$SCHEMA"
  mutate "$@" || { echo "✘ no se pudo aplicar la mutación"; exit 2; }
  local out summary
  out=$("${COMPOSE[@]}" run --build --rm tests npx jest --runInBand test/concurrency.spec.ts 2>&1)
  "${COMPOSE[@]}" down -v >/dev/null 2>&1
  summary=$(printf '%s\n' "$out" | grep -E "^Tests:" | tail -1)
  printf '%s\n' "$out" | grep -E "^\s+✕" | sed 's/^/   /'
  echo "   $summary"
  local got
  if printf '%s\n' "$summary" | grep -q "failed"; then got="detectada"; detected=$((detected + 1)); else got="sobrevive"; survived=$((survived + 1)); fi
  if [ "$got" = "$expect" ]; then
    echo "   ✔ resultado esperado: $got"
  else
    echo "   ✘ INESPERADO: se esperaba «$expect» y fue «$got»"
    unexpected=$((unexpected + 1))
  fi
}

run_mutation sobrevive "capa 1 fuera (UPDATE de la llamada sin «status = 'RINGING'»): las otras dos capas lo cubren" \
  "$DIST" "$L1_OLD" "$L1_NEW"

run_mutation sobrevive "capa 2 fuera (intento sin «status = 'RINGING'»): las otras dos capas lo cubren" \
  "$DIST" "$L2_OLD" "$L2_NEW"

run_mutation detectada "capas 1 y 2 fuera: solo queda el índice único, que rechaza el segundo ganador con un error en vez de ALREADY_TAKEN" \
  "$DIST" "$L1_OLD" "$L1_NEW" "$DIST" "$L2_OLD" "$L2_NEW"

run_mutation detectada "las TRES capas fuera: ya nada impide dos ganadores" \
  "$DIST" "$L1_OLD" "$L1_NEW" "$DIST" "$L2_OLD" "$L2_NEW" "$SCHEMA" "$L3_OLD" ""

run_mutation detectada "agente sin «status = 'AVAILABLE'» al marcarlo ocupado: un agente podría ganar dos llamadas" \
  "$DIST" "$AG_OLD" "$AG_NEW"

echo
echo "Resumen: $detected detectadas y $survived sobrevivieron; $unexpected resultados inesperados."
[ "$unexpected" -eq 0 ]
