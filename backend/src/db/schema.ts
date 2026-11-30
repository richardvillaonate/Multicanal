export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS campaigns (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- para bases creadas antes de poder gestionar campañas, productos y agentes desde el administrador
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT clock_timestamp();

CREATE TABLE IF NOT EXISTS products (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- marcas internas (por ejemplo, que el catálogo inicial ya se sembró y no debe volver a crearse)
CREATE TABLE IF NOT EXISTS app_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);

-- números publicados en los funnels y la campaña/producto a la que pertenecen
CREATE TABLE IF NOT EXISTS phone_numbers (
  number      text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES campaigns(id),
  product     text NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'DISCONNECTED'
             CHECK (status IN ('AVAILABLE', 'BUSY', 'DISCONNECTED')),
  campaigns  text[] NOT NULL DEFAULT '{}',
  products   text[] NOT NULL DEFAULT '{}',
  username      text,
  password_hash text,
  phone         text,
  active        boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- para bases creadas antes de existir el inicio de sesión
ALTER TABLE agents ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS agents_username_key ON agents (username);
-- latencia simulada (ms) con la que se le entrega el timbre a este agente: sirve para demostrar el escenario de latencia
ALTER TABLE agents ADD COLUMN IF NOT EXISTS sim_latency_ms integer NOT NULL DEFAULT 0;

-- personas que llaman desde el navegador (rol «llamante»)
CREATE TABLE IF NOT EXISTS callers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  username      text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  phone         text,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS calls (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_call_id    text NOT NULL UNIQUE,
  from_number         text NOT NULL,
  campaign_id         text NOT NULL REFERENCES campaigns(id),
  product             text NOT NULL,
  status              text NOT NULL
                      CHECK (status IN ('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI','COMPLETED','NO_ANSWER','NO_AGENTS','ABANDONED')),
  provider_connect_ms integer,
  received_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  queue_deadline      timestamptz,
  ringing_at          timestamptz,
  ring_deadline       timestamptz,
  assigned_at         timestamptz,
  ended_at            timestamptz,
  winner_agent_id     uuid REFERENCES agents(id),
  handled_by_ai       boolean NOT NULL DEFAULT false
);
-- para bases creadas antes de existir la cola de espera
ALTER TABLE calls ADD COLUMN IF NOT EXISTS queue_deadline timestamptz;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS handled_by_ai boolean NOT NULL DEFAULT false;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS transferred_at timestamptz;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS caller_id uuid REFERENCES callers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS calls_caller_idx ON calls (caller_id) WHERE caller_id IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'calls_status_check' AND pg_get_constraintdef(oid) LIKE '%WITH_AI%') THEN
    ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_status_check;
    ALTER TABLE calls ADD CONSTRAINT calls_status_check CHECK (status IN
      ('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI','COMPLETED','NO_ANSWER','NO_AGENTS','ABANDONED'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS calls_status_deadline_idx ON calls (status, ring_deadline);
CREATE INDEX IF NOT EXISTS calls_received_idx ON calls (received_at DESC);

-- Devoluciones de llamada: un prospecto que llamó y no pudimos atender (sin agentes, sin respuesta o colgó esperando) no
-- se pierde: queda una tarea que un agente elegible toma, resuelve o suelta. Si el prospecto vuelve a llamar antes, se cierra sola.
CREATE TABLE IF NOT EXISTS callbacks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id          uuid NOT NULL UNIQUE REFERENCES calls(id),
  from_number      text NOT NULL,
  campaign_id      text NOT NULL REFERENCES campaigns(id),
  product          text NOT NULL,
  reason           text NOT NULL CHECK (reason IN ('NO_AGENTS', 'NO_ANSWER', 'ABANDONED')),
  status           text NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING', 'CLAIMED', 'DONE', 'RETURNED', 'CANCELLED', 'EXPIRED')),
  outcome          text CHECK (outcome IN ('CONTACTED_INTERESTED', 'CONTACTED_NOT_INTERESTED', 'NO_ANSWER', 'WRONG_NUMBER', 'DO_NOT_CONTACT')),
  agent_id         uuid REFERENCES agents(id) ON DELETE SET NULL,
  returned_call_id uuid REFERENCES calls(id),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at       timestamptz,
  done_at          timestamptz
);
CREATE INDEX IF NOT EXISTS callbacks_open_idx ON callbacks (status, created_at) WHERE status IN ('PENDING', 'CLAIMED');
CREATE INDEX IF NOT EXISTS callbacks_number_idx ON callbacks (from_number) WHERE status IN ('PENDING', 'CLAIMED');

CREATE TABLE IF NOT EXISTS call_attempts (
  id           bigserial PRIMARY KEY,
  call_id      uuid NOT NULL REFERENCES calls(id),
  agent_id     uuid NOT NULL REFERENCES agents(id),
  status       text NOT NULL
               CHECK (status IN ('RINGING','ACCEPTED','REJECTED','CANCELLED','MISSED')),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  notified_at  timestamptz,
  responded_at timestamptz,
  UNIQUE (call_id, agent_id)
);
-- confirmación de recepción: cuándo el navegador del agente avisó que le llegó el timbre (T2')
ALTER TABLE call_attempts ADD COLUMN IF NOT EXISTS acked_at timestamptz;
CREATE INDEX IF NOT EXISTS attempts_agent_idx ON call_attempts (agent_id, status);
-- Última barrera: la base de datos no admite dos ganadores para la misma llamada.
CREATE UNIQUE INDEX IF NOT EXISTS one_winner_per_call
  ON call_attempts (call_id) WHERE status = 'ACCEPTED';

-- proveedores telefónicos que se gestionan desde el administrador (las credenciales van cifradas en la columna secrets)
CREATE TABLE IF NOT EXISTS telephony_providers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text NOT NULL UNIQUE,
  type       text NOT NULL,
  name       text NOT NULL,
  active     boolean NOT NULL DEFAULT false,
  system     boolean NOT NULL DEFAULT false,
  config     jsonb NOT NULL DEFAULT '{}',
  secrets    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- como máximo un proveedor activo: lo garantiza la base de datos
CREATE UNIQUE INDEX IF NOT EXISTS one_active_provider ON telephony_providers ((true)) WHERE active;

CREATE TABLE IF NOT EXISTS provider_changes (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  action        text NOT NULL,
  provider_slug text,
  detail        jsonb NOT NULL DEFAULT '{}'
);

-- ---------------------------------------------------------------------------------------------
-- Agente IA (Leia): ajustes, base de conocimiento y conversaciones
-- ---------------------------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS unaccent;
-- «unaccent» no es IMMUTABLE por defecto; esta envoltura sí, y permite usarlo en una columna generada
CREATE OR REPLACE FUNCTION ai_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$ SELECT public.unaccent('public.unaccent', $1) $$;

CREATE TABLE IF NOT EXISTS ai_settings (
  id           int PRIMARY KEY CHECK (id = 1),
  enabled      boolean NOT NULL DEFAULT false,
  name         text NOT NULL DEFAULT 'Leia',
  speak        boolean NOT NULL DEFAULT true,
  voice        text,
  model        text,
  llm_timeout_s int,
  greeting     text,
  instructions text,
  fallback_text text,
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO ai_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  content     text NOT NULL,
  campaign_id text REFERENCES campaigns(id) ON DELETE CASCADE,
  active      boolean NOT NULL DEFAULT true,
  source_name text,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS ai_chunks (
  id          bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES ai_documents(id) ON DELETE CASCADE,
  position    int NOT NULL,
  content     text NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('spanish', ai_unaccent(content))) STORED
);
CREATE INDEX IF NOT EXISTS ai_chunks_tsv_idx ON ai_chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS ai_chunks_doc_idx ON ai_chunks (document_id, position);

CREATE TABLE IF NOT EXISTS ai_messages (
  id      bigserial PRIMARY KEY,
  call_id uuid NOT NULL REFERENCES calls(id),
  role    text NOT NULL CHECK (role IN ('caller', 'agent')),
  text    text NOT NULL,
  source  text,
  detail  jsonb NOT NULL DEFAULT '{}',
  at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS ai_messages_call_idx ON ai_messages (call_id, id);

CREATE TABLE IF NOT EXISTS call_events (
  id       bigserial PRIMARY KEY,
  call_id  uuid NOT NULL REFERENCES calls(id),
  agent_id uuid,
  type     text NOT NULL,
  detail   jsonb NOT NULL DEFAULT '{}',
  at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS events_call_idx ON call_events (call_id, id);
-- el panel cuenta estos dos tipos en cada recálculo de estadísticas: sin índice es un recorrido completo de la tabla, que
-- crece sin límite. Parcial: solo se mantiene para esos eventos, así que casi no cuesta en escritura.
CREATE INDEX IF NOT EXISTS events_counted_idx ON call_events (type) WHERE type IN ('CLAIM_REJECTED', 'DUPLICATE_WEBHOOK');
`;
