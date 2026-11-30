import {
  TestApp,
  accept,
  attemptCounts,
  connectAgent,
  connectMonitor,
  createAgent,
  createTestApp,
  emitAck,
  eventTypes,
  expireNow,
  getAgent,
  getCall,
  hangup,
  inboundCall,
  resetData,
  waitFor,
} from './helpers';

describe('Concurrencia y asignación única', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  it.each([2, 3, 10])(
    'cuando %i agentes aceptan a la vez, solo uno gana (25 rondas)',
    async (n) => {
      const agents = await Promise.all(Array.from({ length: n }, () => createAgent(t)));

      for (let round = 0; round < 25; round++) {
        const { call } = await inboundCall(t);
        expect(call.status).toBe('RINGING');
        expect(call.agentsNotified).toBe(n);

        const responses = await Promise.all(agents.map((a) => accept(t, call.id, a.id)));

        const winners = responses.filter((r) => r.status === 200);
        const losers = responses.filter((r) => r.status === 409);
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(n - 1);
        expect(winners[0].body.outcome).toBe('ASSIGNED');
        for (const l of losers) expect(l.body.outcome).toBe('ALREADY_TAKEN');

        const winnerId = winners[0].body.call.winnerAgentId;
        const row = await getCall(t, call.id);
        expect(row.status).toBe('ASSIGNED');
        expect(row.winner_agent_id).toBe(winnerId);
        expect(await attemptCounts(t, call.id)).toEqual({ ACCEPTED: 1, CANCELLED: n - 1 });
        expect((await getAgent(t, winnerId)).status).toBe('BUSY');
        const events = await eventTypes(t, call.id);
        expect(events.filter((e) => e === 'CALL_ASSIGNED')).toHaveLength(1);

        // se libera al ganador para la siguiente ronda
        expect((await hangup(t, call.id, 'agent')).status).toBe(200);
        await t.api.patch(`/api/agents/${winnerId}`).send({ status: 'AVAILABLE' }).expect(200);
      }
    },
  );

  it('un mismo agente no puede ganar dos llamadas a la vez', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const { call: c1 } = await inboundCall(t);
    const { call: c2 } = await inboundCall(t);

    const [r1, r2] = await Promise.all([accept(t, c1.id, a.id), accept(t, c2.id, a.id)]);

    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const failed = r1.status === 409 ? r1 : r2;
    expect(failed.body.outcome).toBe('AGENT_NOT_AVAILABLE');

    const { rows } = await t.db.query(
      `SELECT count(*)::int AS n FROM calls WHERE winner_agent_id = $1 AND status = 'ASSIGNED'`,
      [a.id],
    );
    expect(rows[0].n).toBe(1);

    // la llamada que A no pudo tomar sigue sonando y B puede quedársela
    const lostCallId = failed === r1 ? c1.id : c2.id;
    expect((await getCall(t, lostCallId)).status).toBe('RINGING');
    expect((await accept(t, lostCallId, b.id)).status).toBe(200);
  });

  it('aceptar justo cuando vence el tiempo deja siempre un estado coherente (25 rondas)', async () => {
    const agent = await createAgent(t);

    for (let round = 0; round < 25; round++) {
      await t.api.patch(`/api/agents/${agent.id}`).send({ status: 'AVAILABLE' }).expect(200);
      const { call } = await inboundCall(t);
      await expireNow(t, call.id);

      await Promise.all([accept(t, call.id, agent.id), t.distribution.sweep()]);

      const row = await getCall(t, call.id);
      const counts = await attemptCounts(t, call.id);
      const status = (await getAgent(t, agent.id)).status;
      if (row.status === 'ASSIGNED') {
        expect(row.winner_agent_id).toBe(agent.id);
        expect(counts).toEqual({ ACCEPTED: 1 });
        expect(status).toBe('BUSY');
        await hangup(t, call.id, 'agent');
      } else {
        expect(row.status).toBe('NO_ANSWER');
        expect(row.winner_agent_id).toBeNull();
        expect(counts).toEqual({ MISSED: 1 });
        expect(status).toBe('AVAILABLE');
      }
    }
  });

  it('la base de datos impide dos ganadores aunque el código fallara', async () => {
    const a = await createAgent(t);
    const b = await createAgent(t);
    const { call } = await inboundCall(t);
    await t.db.query(
      `UPDATE call_attempts SET status = 'ACCEPTED' WHERE call_id = $1 AND agent_id = $2`,
      [call.id, a.id],
    );
    await expect(
      t.db.query(`UPDATE call_attempts SET status = 'ACCEPTED' WHERE call_id = $1 AND agent_id = $2`, [
        call.id,
        b.id,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('por WebSocket: tres agentes aceptan a la vez, uno gana y los demás reciben "ya tomada"', async () => {
    const agents = await Promise.all([createAgent(t), createAgent(t), createAgent(t)]);
    const monitor = await connectMonitor(t);
    const clients = await Promise.all(agents.map((a) => connectAgent(t, a.id)));

    const { call } = await inboundCall(t);
    await waitFor(() => clients.every((c) => c.has('call:ringing')));

    const acks = await Promise.all(
      clients.map((c) => emitAck(c.socket, 'call:accept', { callId: call.id })),
    );

    expect(acks.filter((a) => a.ok)).toHaveLength(1);
    const lost = acks.filter((a) => !a.ok);
    expect(lost).toHaveLength(2);
    for (const l of lost) expect(l.code).toBe('ALREADY_TAKEN');

    const winnerIndex = acks.findIndex((a) => a.ok);
    await waitFor(() =>
      clients.every((c, i) => (i === winnerIndex ? c.has('call:assigned') : c.has('call:taken'))),
    );
    const lastCall = await waitFor(() => {
      const updates = monitor.received.filter((r) => r.event === 'call:updated');
      return updates.map((u) => u.payload).filter((p) => p.id === call.id && p.status === 'ASSIGNED')[0];
    });
    expect(lastCall.winnerAgentId).toBe(agents[winnerIndex].id);
    expect(await attemptCounts(t, call.id)).toEqual({ ACCEPTED: 1, CANCELLED: 2 });
  });

  it('el prospecto cuelga justo cuando varios agentes aceptan: el resultado es siempre coherente (30 rondas)', async () => {
    const agents = await Promise.all([createAgent(t), createAgent(t), createAgent(t)]);
    let abandoned = 0;
    let assigned = 0;

    for (let round = 0; round < 30; round++) {
      const { call } = await inboundCall(t);
      expect(call.status).toBe('RINGING');

      const [hang, ...accepts] = await Promise.all([
        hangup(t, call.id, 'prospect'),
        ...agents.map((a) => accept(t, call.id, a.id)),
      ]);
      expect(hang.status).toBe(200); // cuelgue del prospecto: nunca falla, sea cual sea el orden

      const row = await getCall(t, call.id);
      const counts = await attemptCounts(t, call.id);
      const events = await eventTypes(t, call.id);
      const winners = accepts.filter((r) => r.status === 200);

      if (row.status === 'ABANDONED') {
        // el cuelgue ganó: nadie se quedó con la llamada y ningún agente quedó ocupado
        abandoned++;
        expect(winners).toHaveLength(0);
        for (const r of accepts) expect(r.body.outcome).toBe('CALL_ENDED');
        expect(row.winner_agent_id).toBeNull();
        expect(counts.ACCEPTED ?? 0).toBe(0);
        expect(events).not.toContain('CALL_ASSIGNED');
        for (const a of agents) expect((await getAgent(t, a.id)).status).toBe('AVAILABLE');
      } else {
        // un agente aceptó primero y después colgó el prospecto: la llamada se completó con un solo ganador
        assigned++;
        expect(row.status).toBe('COMPLETED');
        expect(winners).toHaveLength(1);
        expect(row.winner_agent_id).toBe(winners[0].body.call.winnerAgentId);
        expect(counts.ACCEPTED).toBe(1);
        expect(events.filter((e) => e === 'CALL_ASSIGNED')).toHaveLength(1);
        expect(events.filter((e) => e === 'CALL_COMPLETED')).toHaveLength(1);
        for (const a of agents) expect((await getAgent(t, a.id)).status).not.toBe('BUSY'); // el ganador quedó liberado
      }
      // en ningún caso queda un intento sonando
      expect(counts.RINGING ?? 0).toBe(0);
      expect(abandoned + assigned).toBe(round + 1);

      // se deja a todos disponibles para la siguiente ronda
      for (const a of agents) await t.api.patch(`/api/agents/${a.id}`).send({ status: 'AVAILABLE' }).expect(200);
    }
  });
});
