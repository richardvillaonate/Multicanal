.PHONY: up stop reset test load logs provider-check backup restore verificar verificar-profundo ia-up ia-down carrera mutacion test-repetir

# Levanta todo (base de datos, Redis, backend y frontend). Los datos se conservan entre ejecuciones.
up:
	docker compose up --build -d
	@echo "Panel: http://localhost:$${FRONTEND_PORT:-4200}   API: http://localhost:$${BACKEND_PORT:-3000}/api"

# Detiene todo SIN borrar datos
stop:
	docker compose stop

# BORRA TODOS LOS DATOS (agentes, llamadas, campañas, proveedores). Pide confirmación escrita.
reset:
	@echo "Esto borra TODOS los datos guardados. Si quieres conservarlos, haz antes: make backup"
	@read -p "Escribe BORRAR para continuar: " ans; [ "$$ans" = "BORRAR" ] || { echo "Cancelado, no se borró nada."; exit 1; }
	docker compose down -v

logs:
	docker compose logs -f backend

# Respaldo de la base de datos en backups/ (un archivo .sql con fecha). Incluye las credenciales de los proveedores
# cifradas y los hashes de contraseñas: guárdalo como algo sensible.
backup:
	@mkdir -p backups
	docker compose exec -T postgres sh -c 'pg_dump -U "$$POSTGRES_USER" -d "$$POSTGRES_DB" --clean --if-exists' > backups/multicanal-$$(date +%Y%m%d-%H%M%S).sql
	@ls -1t backups | head -1 | sed 's/^/Respaldo guardado en backups\//'

# Restaura un respaldo, REEMPLAZANDO los datos actuales:  make restore FILE=backups/multicanal-AAAAMMDD-HHMMSS.sql
# (para poder leer las credenciales de los proveedores hay que usar la misma SECRETS_KEY / JWT_SECRET de cuando se hizo)
restore:
	@test -n "$(FILE)" || { echo "Uso: make restore FILE=backups/archivo.sql"; exit 1; }
	@test -f "$(FILE)" || { echo "No existe $(FILE)"; exit 1; }
	docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"' < "$(FILE)"
	docker compose restart backend

# Pruebas automatizadas con base de datos y Redis desechables (el comando termina con el código de las pruebas)
test:
	docker compose -f docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from tests

# Prueba de carga: 500 llamadas simultáneas contra el sistema levantado con `make up`.
# Crea agentes y llamadas de prueba en la base de datos de la aplicación: úsala en un entorno de pruebas.
load:
	cd backend && API_URL=http://localhost:$${BACKEND_PORT:-3000}/api node scripts/load.mjs

# Estado de la integración telefónica: proveedor activo, qué le falta y llamadas en curso
provider-check:
	cd backend && API_URL=http://localhost:$${BACKEND_PORT:-3000} node scripts/provider-check.mjs

# Revisa que TODO esté bien antes de usar el sistema (contenedores, aplicación, datos y, si está encendida, la IA)
verificar:
	@./scripts/verificar.sh

# Lo mismo, pero además hace pruebas reales de la IA: texto, voz y micrófono (tarda cerca de un minuto)
verificar-profundo:
	@./scripts/verificar.sh --profundo

# Levanta la IA local (Leia): modelo de texto, voz y micrófono. La primera vez descarga solo los modelos (varios GB): mira el avance con  docker compose logs -f ollama-init whisper-init
ia-up:
	docker compose --profile ai up -d

# Apaga la IA local para liberar memoria (los modelos descargados se conservan)
ia-down:
	docker compose --profile ai stop ollama kokoro whisper

# Demostración: varios agentes aceptan LA MISMA llamada a la vez y solo uno gana (5 rondas).
# Crea agentes de prueba y los deja desactivados.  Para cambiar los números:  RACERS=5 ROUNDS=10 make carrera
carrera:
	cd backend && API_URL=http://localhost:$${BACKEND_PORT:-3000}/api node scripts/race.mjs

# Prueba de mutación: rompe a propósito la asignación única y comprueba que las pruebas de concurrencia fallan
mutacion:
	bash scripts/prueba-de-mutacion.sh

# Repite la suite completa N veces (por defecto 10), cada una con una base de datos nueva:  make test-repetir N=20
test-repetir:
	bash scripts/repetir-pruebas.sh $(or $(N),10)
