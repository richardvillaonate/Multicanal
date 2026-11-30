#!/usr/bin/env bash
# Revisa que todo el sistema esté bien ANTES de usarlo.
#
#   ./scripts/verificar.sh             revisión rápida (unos segundos)
#   ./scripts/verificar.sh --profundo  además hace pruebas reales de la IA: texto, voz y micrófono (~1 minuto)
#
# Termina con código 0 si todo está listo y con 1 si algo falla. No crea ni borra datos.
# Solo necesita Docker y curl.

set -u
cd "$(dirname "$0")/.."

DEEP=0
for arg in "$@"; do
  case "$arg" in
    --profundo) DEEP=1 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Opción desconocida: $arg (usa --profundo o --help)"; exit 2 ;;
  esac
done

if [ -t 1 ]; then G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; B=$'\033[1m'; D=$'\033[2m'; N=$'\033[0m'; else G=; R=; Y=; B=; D=; N=; fi
FAILS=0
WARNS=0
DOWNLOADING=''
ok()   { echo "  ${G}✔${N} $1"; }
bad()  { echo "  ${R}✘ $1${N}"; [ -n "${2:-}" ] && echo "      ${B}Qué hacer:${N} $2"; FAILS=$((FAILS + 1)); }
warn() { echo "  ${Y}!${N} $1"; [ -n "${2:-}" ] && echo "      ${D}$2${N}"; WARNS=$((WARNS + 1)); }
title() { echo; echo "${B}$1${N}"; }

# ------------------------------------------------------------------ configuración (lo que haya en .env, o los valores por defecto)
env_value() { # env_value NOMBRE POR_DEFECTO
  local v=""
  if [ -f .env ]; then v=$(grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r"'"'"); fi
  echo "${v:-$2}"
}
FRONT_PORT=${FRONTEND_PORT:-$(env_value FRONTEND_PORT 4200)}
BACK_PORT=${BACKEND_PORT:-$(env_value BACKEND_PORT 3000)}
ADMIN_USER=$(env_value ADMIN_USER admin)
ADMIN_PASSWORD=$(env_value ADMIN_PASSWORD admin123)
AI_ENABLED=$(env_value AI_ENABLED false)
BACK="http://localhost:$BACK_PORT"
FRONT="http://localhost:$FRONT_PORT"

echo "${B}Revisión de Multicanal${N}"

# ------------------------------------------------------------------ 1. herramientas
title "1. Herramientas"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  ok "Docker y Docker Compose están instalados"
else
  bad "No encuentro Docker con Docker Compose" "Instala Docker (https://docs.docker.com/get-docker/) y vuelve a intentarlo."
  echo; echo "${R}${B}No se puede seguir sin Docker.${N}"; exit 1
fi
if ! docker info >/dev/null 2>&1; then
  bad "Docker está instalado pero no está encendido" "Abre Docker Desktop o inicia el servicio (en Linux: sudo systemctl start docker)."
  echo; echo "${R}${B}No se puede seguir sin Docker encendido.${N}"; exit 1
fi
command -v curl >/dev/null 2>&1 && ok "curl está instalado" || { bad "No encuentro curl" "Instálalo (en Linux: sudo apt install curl)."; exit 1; }

# ------------------------------------------------------------------ 2. contenedores
title "2. Contenedores"
STATE=$(docker compose --profile ai ps --all --format '{{.Service}}={{.State}}/{{.Health}}/{{.ExitCode}}' 2>/dev/null)
check_service() { # check_service servicio "para qué sirve" "cómo arreglarlo"
  local line state
  line=$(echo "$STATE" | grep -E "^$1=" | head -1)
  state=${line#*=}
  case "$state" in
    running/healthy/*|running//*) ok "$2 está funcionando" ;;
    running/starting/*) bad "$2 todavía está arrancando" "Espera un minuto y vuelve a ejecutar la revisión." ;;
    running/unhealthy/*) bad "$2 está encendido pero no responde bien" "$3" ;;
    "") bad "$2 no está creado" "$3" ;;
    *) bad "$2 está apagado ($state)" "$3" ;;
  esac
}
UP="docker compose up -d --build"
check_service postgres "La base de datos" "$UP"
check_service redis "Redis (avisos en vivo)" "$UP"
check_service backend "El servidor (backend)" "$UP   y si sigue fallando mira el motivo con: docker compose logs backend"
check_service frontend "La página web" "$UP"

# ------------------------------------------------------------------ 3. aplicación
title "3. Aplicación"
if [ "$(curl -s -m 5 "$BACK/api/health" 2>/dev/null)" = '{"status":"ok"}' ]; then
  ok "El servidor responde ($BACK)"
else
  bad "El servidor no responde en $BACK" "Mira el motivo con: docker compose logs backend"
fi
code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$FRONT/" 2>/dev/null)
[ "$code" = 200 ] && ok "La página web abre ($FRONT)" || bad "La página web no abre en $FRONT (código $code)" "$UP"
if [ "$(curl -s -m 5 "$FRONT/api/health" 2>/dev/null)" = '{"status":"ok"}' ]; then
  ok "La página web se comunica con el servidor"
else
  bad "La página web no logra hablar con el servidor" "Reinicia la página web: docker compose restart frontend"
fi
code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$FRONT/socket.io/?EIO=4&transport=polling" 2>/dev/null)
[ "$code" = 200 ] && ok "Los avisos en vivo funcionan (WebSockets)" || bad "Los avisos en vivo no responden (código $code)" "Reinicia: docker compose restart backend frontend"

LOGIN=$(curl -s -m 8 -X POST "$BACK/api/auth/admin/login" -H 'content-type: application/json' \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASSWORD\"}" 2>/dev/null)
TOKEN=$(echo "$LOGIN" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
if [ -n "$TOKEN" ]; then
  ok "El administrador puede entrar ($ADMIN_USER)"
else
  bad "No pude entrar como administrador" "Revisa ADMIN_USER y ADMIN_PASSWORD en el archivo .env (por defecto: admin / admin123)."
fi
api() { curl -s -m "${2:-10}" -H "authorization: Bearer $TOKEN" "$BACK$1" 2>/dev/null; }
apipost() { curl -s -m "${2:-90}" -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}' "$BACK$1" 2>/dev/null; }

if [ -n "$TOKEN" ]; then
  CATALOG=$(api /api/catalog)
  campaigns=$(echo "$CATALOG" | grep -o '"campaigns":\[[^]]*\]' | grep -o '"id"' | wc -l)
  products=$(echo "$CATALOG" | grep -o '"products":\[[^]]*\]' | grep -o '"id"' | wc -l)
  if [ "$campaigns" -gt 0 ] && [ "$products" -gt 0 ]; then
    ok "Hay $campaigns campañas y $products productos para simular llamadas"
  else
    warn "Faltan campañas o productos" "Créalos en el panel, en los menús Campañas y Productos."
  fi
  INTEG=$(api /api/integrations/status)
  if echo "$INTEG" | grep -q '"ready":true'; then
    name=$(echo "$INTEG" | sed -n 's/.*"activeName":"\([^"]*\)".*/\1/p')
    ok "Proveedor telefónico listo: ${name:-activo}"
  else
    warn "El proveedor telefónico activo tiene la configuración incompleta" "Revísalo en el panel, menú Proveedores."
  fi
  agents=$(api /api/agents | grep -o '"currentCallId"' | wc -l)
  avail=$(api /api/agents | grep -o '"status":"AVAILABLE"' | wc -l)
  if [ "$agents" -gt 0 ]; then
    if [ "$avail" -gt 0 ]; then ok "Hay $agents agentes y $avail conectados y disponibles"
    else warn "Hay $agents agentes, pero ninguno está conectado" "Abre la consola de un agente (/agente/login) para recibir llamadas."; fi
  else
    warn "Todavía no hay agentes" "Créalos en el panel, menú Agentes (o pulsa «Generar 100 agentes»)."
  fi
fi

# ------------------------------------------------------------------ 4. inteligencia artificial
title "4. Inteligencia artificial (Leia)"
if [ "$AI_ENABLED" != "true" ]; then
  echo "  ${D}La IA está apagada (AI_ENABLED=false en .env). Es opcional: sin ella todo lo demás funciona.${N}"
  echo "  ${D}Para encenderla sigue la sección «Encender a Leia» del README.${N}"
else
  AIUP="docker compose --profile ai up -d"
  check_service ollama "El modelo de texto (Ollama)" "$AIUP"
  check_service kokoro "La voz (Kokoro)" "$AIUP"
  check_service whisper "El oído (Whisper, para el micrófono)" "$AIUP"

  # descarga automática de los modelos (la primera vez tarda; después termina en segundos)
  check_download() { # check_download servicio "qué modelo"
    local state
    state=$(echo "$STATE" | grep -E "^$1=" | head -1); state=${state#*=}
    case "$state" in
      "") ;;  # no existe: puede que la IA se levantara de otra forma; las comprobaciones de abajo lo dirán
      running/*) DOWNLOADING="$DOWNLOADING $1 "
                 bad "$2: todavía se está descargando" "Es normal la primera vez (son varios GB). Mira el avance con: docker compose logs -f $1   y vuelve a revisar cuando termine." ;;
      exited//0) ok "$2: descargado" ;;
      *) bad "$2: la descarga falló" "Revisa tu conexión a internet y repítela con: $AIUP   (motivo: docker compose logs $1)" ;;
    esac
  }
  check_download ollama-init "Modelo de texto"
  check_download whisper-init "Modelo del micrófono"

  if [ -n "$TOKEN" ]; then
    S=$(api /api/ai/status)
    if echo "$S" | grep -q '"ready":true'; then
      ok "Leia está activada y lista para atender"
    elif echo "$S" | grep -q '"enabled":false'; then
      warn "Leia está apagada en el panel" "Actívala en el panel: menú Agente IA → Configuración → «Activada»."
    fi

    H=$(api /api/ai/health 20)
    probe() { # probe bloque "nombre" "cómo arreglarlo"
      local block good msg
      # si su modelo se está descargando ya se avisó arriba: no se repite el mismo problema
      case "$1" in llm) echo "$DOWNLOADING" | grep -q ' ollama-init ' && return ;; stt) echo "$DOWNLOADING" | grep -q ' whisper-init ' && return ;; esac
      block=$(echo "$H" | sed -n "s/.*\"$1\":{\"ok\":\\(true\\|false\\),\"message\":\"\\([^\"]*\\)\".*/\\1|\\2/p")
      good=${block%%|*}; msg=${block#*|}
      if [ "$good" = true ]; then ok "$2: $msg"
      elif [ -z "$block" ]; then bad "$2: no pude comprobarlo" "$3"
      else bad "$2: $msg" "$3"; fi
    }
    probe llm "Modelo de texto" "$AIUP   (la descarga es automática; si ya terminó y falla: docker compose logs ollama-init)"
    probe tts "Voz" "Espera un par de minutos (la primera vez descarga su modelo) o mira: docker compose logs kokoro"
    probe stt "Micrófono" "$AIUP   (la descarga es automática; si ya terminó y falla: docker compose logs whisper-init)"
  fi

  if [ -r /proc/meminfo ]; then
    free_gb=$(awk '/MemAvailable/ {printf "%d", $2/1048576}' /proc/meminfo)
    if [ "$free_gb" -lt 4 ]; then
      warn "Queda poca memoria libre (${free_gb} GB)" "La IA necesita unos 4 a 6 GB libres para responder. Cierra programas pesados."
    else
      ok "Hay memoria suficiente para la IA (${free_gb} GB libres)"
    fi
  fi

  # ---------------------------------------------------------------- pruebas reales (solo con --profundo)
  if [ "$DEEP" = 1 ] && [ -n "$TOKEN" ]; then
    title "5. Pruebas reales de la IA (pueden tardar un poco)"
    field() { echo "$1" | sed -n "s/.*\"$2\":\"\\([^\"]*\\)\".*/\\1/p"; }
    ms() { echo "$1" | sed -n 's/.*"latencyMs":\([0-9]*\).*/\1/p'; }
    r=$(apipost /api/ai/test/llm 120)
    if echo "$r" | grep -q '"ok":true'; then ok "El modelo de texto respondió en $(($(ms "$r") / 1000)) s"
    else bad "El modelo de texto no respondió: $(field "$r" message)" "Mira: docker compose logs ollama"; fi
    r=$(apipost /api/ai/test/tts 60)
    if echo "$r" | grep -q '"ok":true'; then ok "La voz generó un audio en $(($(ms "$r") / 1000)) s"
    else bad "La voz no generó audio: $(field "$r" message)" "Mira: docker compose logs kokoro"; fi
    r=$(apipost /api/ai/test/stt 90)
    if echo "$r" | grep -q '"ok":true'; then ok "El micrófono entendió lo que dijo la voz: «$(field "$r" heard)»"
    else bad "El micrófono no entendió bien: $(field "$r" message) $(field "$r" heard)" "Mira: docker compose logs whisper"; fi
  fi
fi

# ------------------------------------------------------------------ resultado
echo
if [ "$FAILS" -eq 0 ]; then
  echo "${G}${B}✔ Todo listo.${N} Entra al panel: $FRONT/admin/login"
  [ "$WARNS" -gt 0 ] && echo "  ${D}($WARNS aviso(s): no impiden usarlo, pero conviene mirarlos.)${N}"
  [ "$DEEP" = 0 ] && [ "$AI_ENABLED" = "true" ] && echo "  ${D}Tip: con --profundo también se prueban de verdad el texto, la voz y el micrófono.${N}"
  exit 0
fi
echo "${R}${B}✘ Hay $FAILS problema(s).${N} Arregla lo marcado arriba y vuelve a ejecutar:  ./scripts/verificar.sh"
exit 1
