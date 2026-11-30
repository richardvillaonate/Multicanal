import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { AuthUser } from '../auth/auth.types';
import { CallsService } from '../calls/calls.service';
import { DistributionService } from '../calls/distribution.service';
import { unwrap } from '../calls/calls.controller';
import { Notifier } from '../core/notifier.service';
import { Db } from '../db/db.service';
import { LeiaService } from '../ai/leia.service';
import { ProvidersService } from '../providers/providers.service';
import { CallerHangupDto, PlaceCallDto } from './callers.dto';

const OPEN = `('RECEIVED','QUEUED','RINGING','ASSIGNED','WITH_AI')`;

/** Lo que hace la persona que llama desde su pantalla: marcar, ver su llamada y colgar. */
@Controller('caller')
@Roles('caller')
export class CallerCallsController {
  constructor(
    private readonly db: Db,
    private readonly calls: CallsService,
    private readonly distribution: DistributionService,
    private readonly notifier: Notifier,
    private readonly leia: LeiaService,
    private readonly providers: ProvidersService,
  ) {}

  /** Número de origen: el teléfono del llamante o, si no tiene, uno estable derivado de su identificador. */
  private fromNumber(callerId: string, phone: string | null): string {
    if (phone) return phone;
    const digits = BigInt('0x' + createHash('sha256').update(callerId).digest('hex').slice(0, 12)) % 10_000_000n;
    return `+1305${digits.toString().padStart(7, '0')}`;
  }

  private async openCallId(callerId: string): Promise<string | null> {
    const { rows } = await this.db.query(`SELECT id FROM calls WHERE caller_id = $1 AND status IN ${OPEN} ORDER BY received_at DESC LIMIT 1`, [callerId]);
    return rows[0]?.id ?? null;
  }

  /** Mi llamada en curso (o la última, para ver cómo terminó) y el estado de la agente IA. */
  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    const { rows } = await this.db.query('SELECT id, name, phone FROM callers WHERE id = $1', [user.callerId]);
    const id = (await this.openCallId(user.callerId!)) ?? (await this.lastCallId(user.callerId!));
    const call = id ? await this.notifier.getCall(id) : null;
    return { caller: { id: rows[0].id, name: rows[0].name, phone: this.fromNumber(rows[0].id, rows[0].phone) }, call };
  }

  private async lastCallId(callerId: string): Promise<string | null> {
    const { rows } = await this.db.query('SELECT id FROM calls WHERE caller_id = $1 ORDER BY received_at DESC LIMIT 1', [callerId]);
    return rows[0]?.id ?? null;
  }

  /** Estado resumido de la agente IA (para saber si se puede hablar con ella). */
  @Get('ai')
  ai() {
    return this.leia.publicStatus();
  }

  @Post('calls')
  @HttpCode(201)
  async place(@Body() dto: PlaceCallDto, @CurrentUser() user: AuthUser) {
    if (await this.openCallId(user.callerId!)) {
      throw new ConflictException({ outcome: 'ALREADY_IN_CALL', message: 'Ya tienes una llamada en curso. Cuélgala antes de marcar otra.' });
    }
    // las llamadas desde el navegador son simuladas: con un proveedor real activo no hay a quién pedirle la llamada
    if ((await this.providers.runtimeActive()).type.type !== 'simulated') {
      throw new ConflictException({
        outcome: 'NEEDS_SIMULATED',
        message: 'Las llamadas desde el navegador solo funcionan con el proveedor «Simulado» activo.',
      });
    }
    // si pidió a Leia y no está lista, se avisa antes de marcar (no se deja una llamada sonando a medias)
    if (dto.withAi) await this.leia.assertCallsEnabled();
    const { rows } = await this.db.query('SELECT id, phone FROM callers WHERE id = $1', [user.callerId]);
    const { call } = await this.calls.inbound(
      {
        providerCallId: `WEB-${randomUUID()}`,
        from: this.fromNumber(rows[0].id, rows[0].phone),
        campaignId: dto.campaignId,
        product: dto.product,
        providerConnectMs: 0,
      },
      { callerId: user.callerId, skipDispatch: dto.withAi === true },
    );
    if (dto.withAi) {
      try {
        return { ...(await this.leia.start(call.id)), call: (await this.notifier.getCall(call.id))! };
      } catch (err) {
        // no quedó con Leia: no se deja una llamada a medias
        await this.db.query(`UPDATE calls SET status = 'ABANDONED', ended_at = clock_timestamp() WHERE id = $1 AND status = 'RECEIVED'`, [call.id]);
        await this.notifier.callChanged(call.id);
        throw err;
      }
    }
    return { call };
  }

  @Post('calls/:id/hangup')
  @HttpCode(200)
  async hangup(@Param('id', ParseUUIDPipe) id: string, @Body() _dto: CallerHangupDto, @CurrentUser() user: AuthUser) {
    await this.assertOwn(id, user);
    const call = unwrap(await this.distribution.hangup(id, 'prospect'));
    return { outcome: call.status, call };
  }

  private async assertOwn(id: string, user: AuthUser) {
    const { rows } = await this.db.query('SELECT caller_id AS c FROM calls WHERE id = $1', [id]);
    if (!rows[0] || rows[0].c !== user.callerId) throw new NotFoundException('La llamada no existe');
  }
}
