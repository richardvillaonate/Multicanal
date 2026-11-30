type Queryable = { query: (text: string, params?: any[]) => Promise<any> };

export type CallbackReason = 'NO_AGENTS' | 'NO_ANSWER' | 'ABANDONED';

/**
 * Deja una tarea de devolución para una llamada que terminó sin atenderse. Se llama DENTRO de la misma transacción
 * que cierra la llamada, así nunca hay una llamada perdida sin su tarea ni al revés. Una llamada tiene a lo sumo una
 * tarea (UNIQUE call_id), y con CALLBACK_TTL_MS=0 no se crea ninguna.
 */
export async function createCallback(q: Queryable, callId: string, reason: CallbackReason, enabled: boolean) {
  if (!enabled) return;
  await q.query(
    `INSERT INTO callbacks (call_id, from_number, campaign_id, product, reason)
     SELECT id, from_number, campaign_id, product, $2 FROM calls WHERE id = $1
     ON CONFLICT (call_id) DO NOTHING`,
    [callId, reason],
  );
}
