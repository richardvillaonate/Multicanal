import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Notifier } from '../core/notifier.service';
import { Db } from '../db/db.service';
import { CreateCatalogItemDto, UpdateCatalogItemDto } from './catalog.dto';

export type CatalogKind = 'campaigns' | 'products';

export interface CatalogItem {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  usage: { agents: number; calls: number; numbers: number };
}

const LABEL: Record<CatalogKind, { singular: string; one: string }> = {
  campaigns: { singular: 'campaña', one: 'La campaña' },
  products: { singular: 'producto', one: 'El producto' },
};

/**
 * Campañas y productos se gestionan igual: se crean con un código estable, se editan (nombre), se activan o
 * desactivan y se eliminan. Un elemento desactivado deja de aceptar llamadas nuevas, pero conserva su historial.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly db: Db,
    private readonly notifier: Notifier,
  ) {}

  // SQL que cuenta dónde se usa cada elemento (para mostrarlo y para decidir si se puede eliminar)
  private usageSql(kind: CatalogKind) {
    return kind === 'campaigns'
      ? {
          agents: `(SELECT count(*)::int FROM agents a WHERE t.id = ANY(a.campaigns))`,
          calls: `(SELECT count(*)::int FROM calls c WHERE c.campaign_id = t.id)`,
          numbers: `(SELECT count(*)::int FROM phone_numbers n WHERE n.campaign_id = t.id)`,
        }
      : {
          agents: `(SELECT count(*)::int FROM agents a WHERE t.id = ANY(a.products))`,
          calls: `(SELECT count(*)::int FROM calls c WHERE c.product = t.id)`,
          numbers: `(SELECT count(*)::int FROM phone_numbers n WHERE n.product = t.id)`,
        };
  }

  private selectSql(kind: CatalogKind) {
    const u = this.usageSql(kind);
    return `SELECT t.id, t.name, t.active, t.created_at AS "createdAt",
                   ${u.agents} AS agents, ${u.calls} AS calls, ${u.numbers} AS numbers
              FROM ${kind} t`;
  }

  private map(row: any): CatalogItem {
    return {
      id: row.id,
      name: row.name,
      active: row.active,
      createdAt: row.createdAt,
      usage: { agents: row.agents, calls: row.calls, numbers: row.numbers },
    };
  }

  async list(kind: CatalogKind): Promise<CatalogItem[]> {
    const { rows } = await this.db.query(`${this.selectSql(kind)} ORDER BY t.active DESC, t.name`);
    return rows.map((r) => this.map(r));
  }

  async get(kind: CatalogKind, id: string): Promise<CatalogItem> {
    const { rows } = await this.db.query(`${this.selectSql(kind)} WHERE t.id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException(`${LABEL[kind].one} «${id}» no existe`);
    return this.map(rows[0]);
  }

  /** Solo lo activo: es lo que se ofrece al simular una llamada. */
  async active() {
    const [campaigns, products] = await Promise.all([
      this.db.query('SELECT id, name FROM campaigns WHERE active ORDER BY name'),
      this.db.query('SELECT id, name FROM products WHERE active ORDER BY name'),
    ]);
    return { campaigns: campaigns.rows, products: products.rows };
  }

  async create(kind: CatalogKind, dto: CreateCatalogItemDto): Promise<CatalogItem> {
    try {
      await this.db.query(`INSERT INTO ${kind} (id, name, active) VALUES ($1, $2, $3)`, [
        dto.id,
        dto.name.trim(),
        dto.active ?? true,
      ]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ConflictException({ outcome: 'CODE_TAKEN', message: `Ya existe ${LABEL[kind].singular === 'campaña' ? 'una campaña' : 'un producto'} con el código «${dto.id}»` });
      }
      throw err;
    }
    return this.get(kind, dto.id);
  }

  async update(kind: CatalogKind, id: string, dto: UpdateCatalogItemDto): Promise<CatalogItem> {
    await this.get(kind, id);
    await this.db.query(`UPDATE ${kind} SET name = COALESCE($2, name), active = COALESCE($3, active) WHERE id = $1`, [
      id,
      dto.name?.trim() ?? null,
      dto.active ?? null,
    ]);
    return this.get(kind, id);
  }

  /**
   * Elimina un elemento que nunca se usó en una llamada. Si tiene historial se debe desactivar (así no se pierde el
   * registro). Al eliminarlo se quita de los agentes que lo tenían y se borran los números publicados que apuntaban a él.
   */
  async remove(kind: CatalogKind, id: string): Promise<void> {
    const item = await this.get(kind, id);
    if (item.usage.calls > 0) {
      throw new ConflictException({
        outcome: 'HAS_HISTORY',
        message: `${LABEL[kind].one} «${item.name}» tiene ${item.usage.calls} llamadas registradas y no se puede eliminar. ${kind === 'campaigns' ? 'Desactívala' : 'Desactívalo'} para que deje de recibir llamadas conservando el historial.`,
        calls: item.usage.calls,
      });
    }
    const touched = await this.db.tx(async (tx) => {
      const col = kind === 'campaigns' ? 'campaigns' : 'products';
      const numberCol = kind === 'campaigns' ? 'campaign_id' : 'product';
      await tx.query(`DELETE FROM phone_numbers WHERE ${numberCol} = $1`, [id]);
      const agents = await tx.query(
        `UPDATE agents SET ${col} = array_remove(${col}, $1) WHERE $1 = ANY(${col}) RETURNING id`,
        [id],
      );
      await tx.query(`DELETE FROM ${kind} WHERE id = $1`, [id]);
      return agents.rows.map((r) => r.id as string);
    });
    // los paneles de los agentes afectados se actualizan solos
    for (const agentId of touched) await this.notifier.agentChanged(agentId);
  }
}
