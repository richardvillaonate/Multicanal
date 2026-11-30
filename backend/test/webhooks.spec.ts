import {
  TestApp,
  attemptCounts,
  createAgent,
  createTestApp,
  eventTypes,
  inboundCall,
  resetData,
} from './helpers';

describe('Escenario 5: webhooks duplicados', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => resetData(t));

  const callsCount = async () =>
    (await t.db.query('SELECT count(*)::int AS n FROM calls')).rows[0].n as number;

  it('el mismo evento enviado dos veces crea una sola llamada y una sola distribución', async () => {
    await createAgent(t);
    await createAgent(t);
    const providerCallId = 'CA-duplicado-1';

    const first = await inboundCall(t, { providerCallId });
    const second = await inboundCall(t, { providerCallId });

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.call.id).toBe(first.call.id);
    expect(await callsCount()).toBe(1);
    expect(await attemptCounts(t, first.call.id)).toEqual({ RINGING: 2 });
    expect((await eventTypes(t, first.call.id)).filter((e) => e === 'DISTRIBUTION_STARTED')).toHaveLength(1);
    expect(await eventTypes(t, first.call.id)).toContain('DUPLICATE_WEBHOOK');
  });

  it('veinte envíos simultáneos del mismo evento producen una sola llamada', async () => {
    await createAgent(t);
    const providerCallId = 'CA-simultaneo';

    const results = await Promise.all(
      Array.from({ length: 20 }, () => t.api.post('/api/calls/inbound').send({
        providerCallId,
        from: '+13055550100',
        campaignId: 'AUTO-FL',
        product: 'AUTO',
      })),
    );

    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.call.id)).size).toBe(1);
    expect(await callsCount()).toBe(1);
    const id = results[0].body.call.id;
    expect(await attemptCounts(t, id)).toEqual({ RINGING: 1 });
  });

  it('si Redis olvidó el evento, la restricción única de Postgres lo sigue frenando', async () => {
    await createAgent(t);
    const providerCallId = 'CA-sin-redis';
    await inboundCall(t, { providerCallId });

    const keys = await t.redis.client.keys('inbound:*');
    if (keys.length) await t.redis.client.del(...keys);

    const again = await inboundCall(t, { providerCallId });
    expect(again.duplicate).toBe(true);
    expect(await callsCount()).toBe(1);
  });

  it('rechaza datos inválidos', async () => {
    await t.api.post('/api/calls/inbound').send({ providerCallId: 'x', from: 'abc', campaignId: 'AUTO-FL', product: 'AUTO' }).expect(400);
    await t.api.post('/api/calls/inbound').send({ providerCallId: 'x', from: '+13055550100', campaignId: 'NO-EXISTE', product: 'AUTO' }).expect(400);
    await t.api.post('/api/calls/inbound').send({ providerCallId: 'x', from: '+13055550100', campaignId: 'AUTO-FL', product: 'OTRO' }).expect(400);
  });
});
