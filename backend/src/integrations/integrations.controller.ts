import { Controller, Get } from '@nestjs/common';
import { Db } from '../db/db.service';
import { ProvidersService } from '../providers/providers.service';

/** Resumen de la integración telefónica: sirve para comprobar un cambio de proveedor y para el distintivo del panel. */
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly db: Db,
    private readonly providers: ProvidersService,
  ) {}

  @Get('status')
  async status() {
    const list = await this.providers.list();
    const active = list.find((p) => p.active);

    const { rows } = await this.db.query(`SELECT count(*)::int AS n FROM agents WHERE phone IS NULL`);
    const { rows: busy } = await this.db.query(
      `SELECT count(*)::int AS n FROM calls WHERE status IN ('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI')`,
    );
    return {
      active: active?.slug ?? null,
      activeName: active?.name ?? null,
      activeType: active?.type ?? null,
      // un proveedor real exige que el agente tenga teléfono para poder conectarle la llamada
      requiresAgentPhone: active?.requiresAgentPhone ?? false,
      agentsWithoutPhone: rows[0].n,
      callsInProgress: busy[0].n,
      ready: !!active?.ready,
      providers: list.map((p) => ({
        name: p.slug,
        label: p.name,
        type: p.type,
        active: p.active,
        ready: p.ready,
        missing: p.missing,
        webhooks: p.webhooks,
      })),
    };
  }
}
