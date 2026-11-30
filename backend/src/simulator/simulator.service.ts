import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CallsService } from '../calls/calls.service';
import { DistributionService } from '../calls/distribution.service';
import { Notifier } from '../core/notifier.service';
import { Db } from '../db/db.service';
import { BurstDto, RaceDto } from './simulator.dto';

const round = (n: number) => Math.round(n * 10) / 10;

function percentiles(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0);
  return { p50: round(q(0.5)), p95: round(q(0.95)), p99: round(q(0.99)), max: round(s[s.length - 1] ?? 0) };
}

const fakeNumber = () => `+1305${Math.floor(Math.random() * 9_000_000) + 1_000_000}`;

/**
 * Herramientas para demostrar el sistema desde el panel: las mismas operaciones que haría un proveedor y varios agentes,
 * disparadas desde el servidor para que sean realmente simultáneas. No tocan ninguna regla: entran por los mismos
 * métodos que usa todo lo demás.
 */
@Injectable()
export class SimulatorService {
  constructor(
    private readonly db: Db,
    private readonly calls: CallsService,
    private readonly distribution: DistributionService,
    private readonly notifier: Notifier,
  ) {}

  /** Entra una llamada y todos los agentes que están sonando la aceptan en el mismo instante. */
  async race(dto: RaceDto) {
    const eligible = await this.db.query(
      `SELECT count(*)::int AS n FROM agents
        WHERE status = 'AVAILABLE' AND $1 = ANY(campaigns) AND $2 = ANY(products)`,
      [dto.campaignId, dto.product],
    );
    if (eligible.rows[0].n < 2) {
      throw new ConflictException({
        outcome: 'NOT_ENOUGH_AGENTS',
        message: 'Para una carrera hacen falta al menos 2 agentes disponibles que atiendan esa campaña y ese producto.',
      });
    }

    const { call } = await this.calls.inbound({
      providerCallId: `SIM-RACE-${randomUUID()}`,
      from: fakeNumber(),
      campaignId: dto.campaignId,
      product: dto.product,
      providerConnectMs: 80 + Math.floor(Math.random() * 300),
    });

    const ringing = await this.db.query(
      `SELECT a.agent_id AS id, g.name FROM call_attempts a JOIN agents g ON g.id = a.agent_id
        WHERE a.call_id = $1 AND a.status = 'RINGING' ORDER BY random() LIMIT $2`,
      [call.id, dto.racers ?? 3],
    );
    const started = performance.now();
    const results = await Promise.all(
      ringing.rows.map(async (r) => {
        const t0 = performance.now();
        const outcome = await this.distribution.accept(call.id, r.id);
        return { agentId: r.id as string, agentName: r.name as string, outcome: outcome.ok ? 'ASSIGNED' : outcome.code, ms: round(performance.now() - t0) };
      }),
    );
    const winner = results.find((r) => r.outcome === 'ASSIGNED') ?? null;
    return {
      callId: call.id,
      racers: results.length,
      durationMs: round(performance.now() - started),
      winner,
      assigned: results.filter((r) => r.outcome === 'ASSIGNED').length, // siempre 1
      results,
    };
  }

  /** Entran `count` llamadas al mismo tiempo, como si el proveedor mandara una ráfaga de webhooks. */
  async burst(dto: BurstDto) {
    const run = randomUUID().slice(0, 8);
    const latencies: number[] = [];
    let errors = 0;
    const started = performance.now();
    await Promise.all(
      Array.from({ length: dto.count }, async (_, i) => {
        const t0 = performance.now();
        try {
          await this.calls.inbound({
            providerCallId: `SIM-BURST-${run}-${i}`,
            from: fakeNumber(),
            campaignId: dto.campaignId,
            product: dto.product,
            providerConnectMs: 80 + Math.floor(Math.random() * 300),
          });
        } catch {
          errors++;
        }
        latencies.push(performance.now() - t0);
      }),
    );
    const durationMs = performance.now() - started;
    const { rows } = await this.db.query(
      `SELECT status, count(*)::int AS n FROM calls WHERE provider_call_id LIKE $1 GROUP BY status`,
      [`SIM-BURST-${run}-%`],
    );
    return {
      count: dto.count,
      errors,
      durationMs: Math.round(durationMs),
      callsPerSecond: Math.round((dto.count / durationMs) * 1000),
      latencyMs: percentiles(latencies),
      byStatus: Object.fromEntries(rows.map((r) => [r.status, r.n])),
    };
  }

  /** Latencia simulada con la que se le entrega el timbre a un agente. */
  async setLatency(agentId: string, ms: number) {
    const { rowCount } = await this.db.query('UPDATE agents SET sim_latency_ms = $2 WHERE id = $1', [agentId, ms]);
    if (!rowCount) throw new NotFoundException('Agente no encontrado');
    return this.notifier.agentChanged(agentId);
  }
}
