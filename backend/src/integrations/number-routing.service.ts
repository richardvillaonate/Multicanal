import { Injectable } from '@nestjs/common';
import { Db } from '../db/db.service';

/**
 * Qué campaña y producto corresponden al número que marcó el prospecto. Es independiente del proveedor.
 * Si la campaña o el producto están desactivados (o ya no existen), el número no enruta: la llamada se rechaza.
 */
@Injectable()
export class NumberRoutingService {
  constructor(private readonly db: Db) {}

  async resolve(number: string): Promise<{ campaignId: string; product: string } | null> {
    const { rows } = await this.db.query(
      `SELECT n.campaign_id AS "campaignId", n.product
         FROM phone_numbers n
         JOIN campaigns c ON c.id = n.campaign_id AND c.active
         JOIN products p ON p.id = n.product AND p.active
        WHERE n.number = $1`,
      [number],
    );
    return rows[0] ?? null;
  }
}
