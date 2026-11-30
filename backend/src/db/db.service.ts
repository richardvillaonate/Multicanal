import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { config } from '../config';
import { SEED_CAMPAIGNS, SEED_NUMBERS, SEED_PRODUCTS } from '../constants';
import { SCHEMA_SQL } from './schema';

export type Tx = PoolClient;

@Injectable()
export class Db implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Db.name);
  readonly pool = new Pool({ connectionString: config.databaseUrl, max: config.dbPoolSize });
  private resolveReady!: () => void;
  /** Se cumple cuando el esquema ya está creado: lo esperan los servicios que leen datos al arrancar. */
  readonly ready = new Promise<void>((resolve) => (this.resolveReady = resolve));

  async onModuleInit() {
    await this.connectWithRetry();
    // Un lock de sesión evita que dos instancias creen el esquema a la vez.
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(727001)');
      await client.query(SCHEMA_SQL);
      await this.seedCatalog(client);
      await client.query('SELECT pg_advisory_unlock(727001)');
      this.resolveReady();
    } finally {
      client.release();
    }
  }

  /**
   * Catálogo inicial (campañas, productos y números de ejemplo). Se siembra UNA sola vez: si luego el administrador
   * elimina o edita algo, un reinicio no lo vuelve a crear.
   */
  async seedCatalog(client: { query: (text: string, params?: unknown[]) => Promise<any> } = this.pool) {
    const done = await client.query(`SELECT 1 FROM app_meta WHERE key = 'catalog_seeded'`);
    if (done.rowCount) return;
    for (const c of SEED_CAMPAIGNS) {
      await client.query('INSERT INTO campaigns (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [c.id, c.name]);
    }
    for (const p of SEED_PRODUCTS) {
      await client.query('INSERT INTO products (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [p.id, p.name]);
    }
    for (const n of SEED_NUMBERS) {
      await client.query(
        'INSERT INTO phone_numbers (number, campaign_id, product) VALUES ($1, $2, $3) ON CONFLICT (number) DO NOTHING',
        [n.number, n.campaignId, n.product],
      );
    }
    await client.query(`INSERT INTO app_meta (key, value) VALUES ('catalog_seeded', 'true') ON CONFLICT (key) DO NOTHING`);
  }

  private async connectWithRetry(attempts = 20) {
    for (let i = 1; i <= attempts; i++) {
      try {
        await this.pool.query('SELECT 1');
        return;
      } catch (err) {
        if (i === attempts) throw err;
        this.logger.warn(`Postgres no responde (intento ${i}/${attempts}), reintentando...`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  query<T extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, params);
  }

  async tx<T>(fn: (client: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
