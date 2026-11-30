import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { config } from '../config';
import { Db } from '../db/db.service';
import { RedisService } from '../redis/redis.service';
import { ProviderWebhookAdapter } from '../integrations/webhook-adapter.port';
import { TelephonyProvider } from '../telephony/telephony.port';
import { CreateProviderDto, UpdateProviderDto } from './providers.dto';
import { FieldDef, ProviderConfig, ProviderType, TestResult } from './provider-type';
import { ProviderTypeRegistry } from './provider-type.registry';
import { decryptSecret, encryptSecret, secretHint } from './secrets';

const CHANGED_CHANNEL = 'providers:changed';
const CACHE_TTL_MS = 5000;

interface ProviderRow {
  id: string;
  slug: string;
  type: string;
  name: string;
  active: boolean;
  system: boolean;
  config: Record<string, string>;
  secrets: Record<string, string>;
  created_at: Date;
  updated_at: Date;
}

/** Lo que el sistema usa en plena llamada: los adaptadores ya construidos con la configuración de ese proveedor. */
export interface Runtime {
  row: ProviderRow;
  type: ProviderType;
  cfg: ProviderConfig;
  telephony: TelephonyProvider;
  webhook?: ProviderWebhookAdapter;
}

export interface ProviderView {
  id: string;
  slug: string;
  type: string;
  typeLabel: string;
  name: string;
  active: boolean;
  system: boolean;
  ready: boolean;
  missing: string[];
  problems: string[];
  /** Valores no secretos (con sus valores por defecto). */
  config: Record<string, string>;
  /** Estado de cada secreto: si está puesto y una pista (nunca el valor). */
  secrets: Record<string, { set: boolean; hint: string | null }>;
  webhooks: string[];
  requiresAgentPhone: boolean;
  createdAt: string;
  updatedAt: string;
}

const slugify = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

const conflict = (outcome: string, message: string, extra: Record<string, unknown> = {}) =>
  new ConflictException({ outcome, message, ...extra });

@Injectable()
export class ProvidersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProvidersService.name);
  private cache: { at: number; bySlug: Map<string, Runtime>; active?: Runtime } | null = null;
  private ready?: Promise<void>;
  private sub?: Redis;

  constructor(
    private readonly db: Db,
    private readonly redis: RedisService,
    readonly types: ProviderTypeRegistry,
  ) {}

  onModuleInit() {
    void this.ensureReady().catch((err) => this.logger.error(`no se pudieron preparar los proveedores: ${err.message}`));
    // Si otra instancia cambia un proveedor, esta olvida lo que tenía en memoria.
    try {
      this.sub = this.redis.duplicate();
      this.sub.on('error', () => undefined);
      void this.sub.subscribe(CHANGED_CHANNEL).catch(() => undefined);
      this.sub.on('message', () => this.invalidate());
    } catch {
      // sin Redis solo cuenta el tiempo de vida del caché
    }
  }

  async onModuleDestroy() {
    await this.sub?.quit().catch(() => undefined);
  }

  // ------------------------------------------------------------------ arranque

  private ensureReady(): Promise<void> {
    this.ready ??= this.db.ready.then(() => this.ensureDefaults());
    return this.ready;
  }

  /**
   * Primer arranque con la base vacía: se crea el proveedor «Simulado» (activo) y, si el entorno trae un proveedor
   * real completo (TELEPHONY_PROVIDER + credenciales), se crea también y se deja activo. Después el entorno ya no
   * manda: los proveedores se gestionan desde el administrador.
   */
  async ensureDefaults(): Promise<void> {
    const client = await this.db.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(727002)');
      const { rows } = await client.query('SELECT count(*)::int AS n FROM telephony_providers');
      if (rows[0].n === 0) {
        await client.query(
          `INSERT INTO telephony_providers (slug, type, name, active, system) VALUES ('simulated', 'simulated', 'Simulado', true, true)`,
        );
        await this.recordWith(client, 'seeded', 'simulated', { source: 'default' });

        const fromEnv = this.bootstrapFromEnv();
        if (fromEnv) {
          await client.query('UPDATE telephony_providers SET active = false WHERE active');
          await client.query(
            `INSERT INTO telephony_providers (slug, type, name, active, config, secrets) VALUES ($1, $2, $3, true, $4, $5)`,
            [fromEnv.type, fromEnv.type, this.types.get(fromEnv.type)!.label, fromEnv.config, fromEnv.secrets],
          );
          await this.recordWith(client, 'seeded', fromEnv.type, { source: 'env' });
        }
      }
      await client.query('SELECT pg_advisory_unlock(727002)');
    } finally {
      client.release();
    }
    this.invalidate();
  }

  private bootstrapFromEnv(): { type: string; config: Record<string, string>; secrets: Record<string, string> } | null {
    const base = config.publicBaseUrl;
    if (config.telephonyProvider === 'twilio' && config.twilioAccountSid && config.twilioAuthToken) {
      return {
        type: 'twilio',
        config: { publicBaseUrl: base, accountSid: config.twilioAccountSid },
        secrets: { authToken: encryptSecret(config.twilioAuthToken) },
      };
    }
    if (config.telephonyProvider === 'telnyx' && config.telnyxApiKey && config.telnyxPublicKey) {
      return {
        type: 'telnyx',
        config: { publicBaseUrl: base, publicKey: config.telnyxPublicKey },
        secrets: { apiKey: encryptSecret(config.telnyxApiKey) },
      };
    }
    return null;
  }

  // ------------------------------------------------------------------ lectura

  typeList() {
    return this.types.all().map((t) => ({
      type: t.type,
      label: t.label,
      description: t.description,
      requiresAgentPhone: t.requiresAgentPhone,
      hasWebhooks: !!t.createWebhook,
      fields: t.fields,
    }));
  }

  async list(): Promise<ProviderView[]> {
    await this.ensureReady();
    const { rows } = await this.db.query<ProviderRow>(
      'SELECT * FROM telephony_providers ORDER BY active DESC, system DESC, created_at',
    );
    return rows.map((r) => this.view(r));
  }

  async get(id: string): Promise<ProviderView> {
    return this.view(await this.row(id));
  }

  async changes(limit = 30) {
    await this.ensureReady();
    const { rows } = await this.db.query(
      `SELECT id, at, action, provider_slug AS "providerSlug", detail
         FROM provider_changes ORDER BY id DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    );
    return rows;
  }

  private async row(id: string): Promise<ProviderRow> {
    await this.ensureReady();
    const { rows } = await this.db.query<ProviderRow>('SELECT * FROM telephony_providers WHERE id = $1', [id]);
    if (!rows[0]) throw new NotFoundException('Proveedor no encontrado');
    return rows[0];
  }

  // ------------------------------------------------------------------ crear y editar

  async create(dto: CreateProviderDto): Promise<ProviderView> {
    await this.ensureReady();
    const type = this.types.get(dto.type);
    if (!type) throw new BadRequestException(`Tipo de proveedor desconocido: ${dto.type}`);
    const slug = dto.slug ?? (await this.freeSlug(slugify(dto.name) || type.type));
    const { config: cfg, secrets } = this.applyInput(type, dto.config ?? {}, {}, {});

    try {
      const { rows } = await this.db.query<ProviderRow>(
        `INSERT INTO telephony_providers (slug, type, name, config, secrets) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [slug, type.type, dto.name.trim(), cfg, secrets],
      );
      await this.record('created', slug, { type: type.type, fields: Object.keys(dto.config ?? {}) });
      this.changed();
      return this.view(rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('SLUG_TAKEN', `Ya existe un proveedor con el identificador «${slug}»`);
      }
      throw err;
    }
  }

  async update(id: string, dto: UpdateProviderDto): Promise<ProviderView> {
    const row = await this.row(id);
    const type = this.typeOf(row);
    const { config: cfg, secrets } = this.applyInput(type, dto.config ?? {}, row.config, row.secrets);

    // El proveedor activo atiende llamadas ahora mismo: no se permite dejarlo incompleto.
    if (row.active) {
      const missing = this.missingOf(type, this.resolve(type, cfg, secrets).cfg);
      if (missing.length) {
        throw conflict('WOULD_BREAK_ACTIVE', `Es el proveedor activo y quedaría incompleto (falta: ${missing.join(', ')})`, { missing });
      }
    }

    const { rows } = await this.db.query<ProviderRow>(
      `UPDATE telephony_providers
          SET name = COALESCE($2, name), config = $3, secrets = $4, updated_at = clock_timestamp()
        WHERE id = $1 RETURNING *`,
      [id, dto.name?.trim() ?? null, cfg, secrets],
    );
    // Se registra qué campos cambiaron, nunca sus valores.
    await this.record('updated', row.slug, {
      name: dto.name !== undefined && dto.name.trim() !== row.name,
      fields: Object.keys(dto.config ?? {}).filter((k) => !this.isEmptySecret(type, k, dto.config![k])),
    });
    this.changed();
    return this.view(rows[0]);
  }

  async remove(id: string): Promise<void> {
    const row = await this.row(id);
    if (row.active) throw conflict('ACTIVE_PROVIDER', 'No se puede eliminar el proveedor activo: activa otro primero');
    if (row.system) throw conflict('SYSTEM_PROVIDER', 'El proveedor Simulado es del sistema y no se puede eliminar');
    await this.db.query('DELETE FROM telephony_providers WHERE id = $1', [id]);
    await this.record('deleted', row.slug, { type: row.type });
    this.changed();
  }

  // ------------------------------------------------------------------ activar

  /**
   * Cambia el proveedor activo, en caliente (sin reiniciar). Antes comprueba que esté completo y que no haya
   * llamadas en curso: una llamada que empezó con el proveedor anterior no se puede conectar ni cortar con el nuevo.
   */
  async activate(id: string, force = false) {
    const row = await this.row(id);
    const type = this.typeOf(row);
    const view = this.view(row);

    if (row.active) return { provider: view, warnings: await this.warnings(type) };
    if (!view.ready) {
      throw conflict('NOT_READY', `Falta configurar: ${view.missing.join(', ') || view.problems.join(' ')}`, {
        missing: view.missing,
      });
    }
    const warnings = await this.warnings(type);
    if (warnings.callsInProgress > 0 && !force) {
      throw conflict(
        'CALLS_IN_PROGRESS',
        `Hay ${warnings.callsInProgress} llamadas en curso. Conviene cambiar con 0; confirma para cambiar de todos modos.`,
        { callsInProgress: warnings.callsInProgress },
      );
    }

    const previous = (await this.db.query<ProviderRow>('SELECT slug FROM telephony_providers WHERE active')).rows[0];
    try {
      await this.db.tx(async (tx) => {
        await tx.query('UPDATE telephony_providers SET active = false WHERE active');
        await tx.query('UPDATE telephony_providers SET active = true, updated_at = clock_timestamp() WHERE id = $1', [id]);
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw conflict('CONCURRENT_CHANGE', 'Otro administrador cambió el proveedor al mismo tiempo; revisa e inténtalo de nuevo');
      }
      throw err;
    }
    await this.record('activated', row.slug, {
      from: previous?.slug ?? null,
      forced: force && warnings.callsInProgress > 0,
      callsInProgress: warnings.callsInProgress,
    });
    this.changed();
    return { provider: await this.get(id), warnings };
  }

  private async warnings(type: ProviderType) {
    const calls = await this.db.query(
      `SELECT count(*)::int AS n FROM calls WHERE status IN ('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI')`,
    );
    const agents = type.requiresAgentPhone
      ? (await this.db.query('SELECT count(*)::int AS n FROM agents WHERE phone IS NULL')).rows[0].n
      : 0;
    return { callsInProgress: calls.rows[0].n as number, agentsWithoutPhone: agents as number };
  }

  // ------------------------------------------------------------------ probar

  async test(id: string): Promise<TestResult> {
    const row = await this.row(id);
    const type = this.typeOf(row);
    const { cfg } = this.resolve(type, row.config, row.secrets);
    let result: TestResult;
    try {
      const missing = this.missingOf(type, cfg);
      result = missing.length
        ? { ok: false, message: `Falta configurar: ${missing.join(', ')}` }
        : await type.test(cfg);
    } catch (err) {
      result = { ok: false, message: `No se pudo conectar: ${(err as Error).message}` };
    }
    await this.record('tested', row.slug, { ok: result.ok });
    return result;
  }

  // ------------------------------------------------------------------ lo que usa el sistema en plena llamada

  async runtimeActive(): Promise<Runtime> {
    const { active } = await this.runtimes();
    if (!active) throw new Error('No hay ningún proveedor telefónico activo');
    return active;
  }

  async runtimeBySlug(slug: string): Promise<Runtime | undefined> {
    return (await this.runtimes()).bySlug.get(slug);
  }

  /** Olvida lo que hay en memoria (se vuelve a leer de la base en el siguiente uso). */
  invalidate() {
    this.cache = null;
  }

  private async runtimes() {
    await this.ensureReady();
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) return this.cache;
    const { rows } = await this.db.query<ProviderRow>('SELECT * FROM telephony_providers');
    const bySlug = new Map<string, Runtime>();
    let active: Runtime | undefined;
    for (const row of rows) {
      try {
        const type = this.typeOf(row);
        const { cfg } = this.resolve(type, row.config, row.secrets);
        const runtime: Runtime = {
          row,
          type,
          cfg,
          telephony: type.createTelephony(cfg),
          webhook: type.createWebhook?.(cfg),
        };
        bySlug.set(row.slug, runtime);
        if (row.active) active = runtime;
      } catch (err) {
        this.logger.error(`proveedor «${row.slug}» no se pudo preparar: ${(err as Error).message}`);
      }
    }
    this.cache = { at: Date.now(), bySlug, active };
    return this.cache;
  }

  /** Cambió algo: se invalida aquí y se avisa a las demás instancias. */
  private changed() {
    this.invalidate();
    void this.redis.client.publish(CHANGED_CHANNEL, '1').catch(() => undefined);
  }

  // ------------------------------------------------------------------ configuración y secretos

  private typeOf(row: ProviderRow): ProviderType {
    const type = this.types.get(row.type);
    if (!type) throw new Error(`El tipo de proveedor «${row.type}» ya no existe`);
    return type;
  }

  private isEmptySecret(type: ProviderType, key: string, value: unknown) {
    const field = type.fields.find((f) => f.key === key);
    return !!field?.secret && (value === undefined || value === null || value === '');
  }

  /** Mezcla lo que llega con lo ya guardado: valida, cifra los secretos y deja intactos los que vienen vacíos. */
  private applyInput(
    type: ProviderType,
    input: Record<string, unknown>,
    currentConfig: Record<string, string>,
    currentSecrets: Record<string, string>,
  ) {
    const fields = new Map(type.fields.map((f) => [f.key, f]));
    const cfg = { ...currentConfig };
    const secrets = { ...currentSecrets };

    for (const [key, raw] of Object.entries(input)) {
      const field = fields.get(key);
      if (!field) throw new BadRequestException(`El campo «${key}» no existe en ${type.label}`);
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        throw new BadRequestException(`«${field.label}» debe ser texto`);
      }
      const value = (raw ?? '').toString().trim();

      if (field.secret) {
        if (value) secrets[key] = encryptSecret(value);
        continue; // vacío = dejar el secreto que ya está
      }
      if (!value) {
        delete cfg[key];
        continue;
      }
      cfg[key] = this.validateValue(field, value);
    }
    return { config: cfg, secrets };
  }

  private validateValue(field: FieldDef, value: string): string {
    if (value.length > 500) throw new BadRequestException(`«${field.label}» es demasiado largo`);
    if (field.kind === 'url') {
      if (!/^https?:\/\/[^\s/]+/i.test(value)) {
        throw new BadRequestException(`«${field.label}» debe ser una URL que empiece con http:// o https://`);
      }
      return value.replace(/\/+$/, '');
    }
    if (field.kind === 'number' && !(Number(value) > 0)) {
      throw new BadRequestException(`«${field.label}» debe ser un número mayor que 0`);
    }
    return value;
  }

  /** Valores finales de un proveedor: por defecto + guardados + secretos descifrados. */
  private resolve(type: ProviderType, stored: Record<string, string>, storedSecrets: Record<string, string>) {
    const cfg: ProviderConfig = {};
    const problems: string[] = [];
    for (const f of type.fields) {
      if (f.secret) {
        const enc = storedSecrets[f.key];
        if (!enc) continue;
        try {
          cfg[f.key] = decryptSecret(enc);
        } catch {
          problems.push(`No se pudo descifrar «${f.label}» (¿cambió SECRETS_KEY?). Vuelve a escribirlo.`);
        }
      } else {
        cfg[f.key] = stored[f.key] ?? f.default ?? '';
      }
    }
    return { cfg, problems };
  }

  private missingOf(type: ProviderType, cfg: ProviderConfig): string[] {
    return type.fields.filter((f) => f.required && !cfg[f.key]).map((f) => f.label);
  }

  private view(row: ProviderRow): ProviderView {
    const type = this.types.get(row.type);
    if (!type) {
      return {
        id: row.id, slug: row.slug, type: row.type, typeLabel: row.type, name: row.name, active: row.active,
        system: row.system, ready: false, missing: [], problems: [`El tipo «${row.type}» ya no existe`],
        config: {}, secrets: {}, webhooks: [], requiresAgentPhone: false,
        createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
      };
    }
    const { cfg, problems } = this.resolve(type, row.config, row.secrets);
    const missing = this.missingOf(type, cfg);

    const config: Record<string, string> = {};
    const secrets: ProviderView['secrets'] = {};
    for (const f of type.fields) {
      if (f.secret) {
        secrets[f.key] = cfg[f.key] ? { set: true, hint: secretHint(cfg[f.key]) } : { set: false, hint: null };
      } else if (cfg[f.key]) {
        config[f.key] = cfg[f.key];
      }
    }
    const base = cfg.publicBaseUrl;
    return {
      id: row.id,
      slug: row.slug,
      type: row.type,
      typeLabel: type.label,
      name: row.name,
      active: row.active,
      system: row.system,
      ready: missing.length === 0 && problems.length === 0,
      missing,
      problems,
      config,
      secrets,
      webhooks:
        type.createWebhook && base ? [`${base}/api/webhooks/${row.slug}/voice`, `${base}/api/webhooks/${row.slug}/status`] : [],
      requiresAgentPhone: type.requiresAgentPhone,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private async freeSlug(base: string): Promise<string> {
    const candidate = base.length >= 3 ? base : `${base}-proveedor`;
    for (let n = 1; n < 100; n++) {
      const slug = n === 1 ? candidate : `${candidate.slice(0, 36)}-${n}`;
      const { rowCount } = await this.db.query('SELECT 1 FROM telephony_providers WHERE slug = $1', [slug]);
      if (!rowCount) return slug;
    }
    return `${candidate.slice(0, 30)}-${Date.now()}`;
  }

  // ------------------------------------------------------------------ bitácora de cambios

  private record(action: string, slug: string | null, detail: Record<string, unknown>) {
    return this.recordWith(this.db, action, slug, detail);
  }

  private async recordWith(
    q: { query: (text: string, params?: any[]) => Promise<any> },
    action: string,
    slug: string | null,
    detail: Record<string, unknown>,
  ) {
    await q.query('INSERT INTO provider_changes (action, provider_slug, detail) VALUES ($1, $2, $3)', [
      action,
      slug,
      JSON.stringify(detail),
    ]);
  }
}
