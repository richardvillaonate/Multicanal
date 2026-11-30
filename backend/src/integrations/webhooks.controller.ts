import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/auth.decorators';
import { CallsService } from '../calls/calls.service';
import { DistributionService } from '../calls/distribution.service';
import { ProvidersService } from '../providers/providers.service';
import { TelephonyProvider } from '../telephony/telephony.port';
import { NumberRoutingService } from './number-routing.service';
import { ProviderReply, ProviderWebhookAdapter, VoiceOutcome } from './webhook-adapter.port';

/**
 * Webhooks de los proveedores. Aquí solo hay traducción: el adaptador del proveedor convierte
 * el webhook a eventos de Ecomfy y estos entran por el mismo servicio que usa el simulador,
 * así que la idempotencia, la distribución y la asignación única son idénticas para todos.
 * No usan sesión (JWT): se autentican con la firma del proveedor.
 *
 * La URL lleva el identificador del proveedor (/api/webhooks/<slug>/voice) y se usa la configuración de ESE
 * proveedor (credenciales, URL pública). Solo atiende al proveedor ACTIVO: los webhooks de uno que ya no se usa
 * se rechazan, para que no entren llamadas que el sistema no sabría conectar.
 */
@Public()
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly providers: ProvidersService,
    private readonly routing: NumberRoutingService,
    private readonly calls: CallsService,
    private readonly distribution: DistributionService,
    private readonly telephony: TelephonyProvider,
  ) {}

  /**
   * Llamada entrante o aviso de estado. Las dos rutas hacen lo mismo porque algunos proveedores
   * (Telnyx) mandan todos sus eventos a una sola URL; el adaptador distingue de qué evento se trata.
   */
  @Post(':provider/voice')
  @HttpCode(200)
  voice(
    @Param('provider') provider: string,
    @Req() req: Request,
    @Body() body: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.handle(provider, req, body, res);
  }

  @Post(':provider/status')
  @HttpCode(200)
  status(
    @Param('provider') provider: string,
    @Req() req: Request,
    @Body() body: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.handle(provider, req, body, res);
  }

  private async handle(slug: string, req: Request, body: any, res: Response) {
    const adapter = await this.adapter(slug, req, body);

    // 1) llamada entrante
    const event = adapter.parseVoice(body);
    if (event) {
      const route = await this.routing.resolve(event.to);
      if (!route) {
        // Número que no es de ninguna campaña: no se crea nada y se corta la llamada.
        await this.runSafe(() => this.telephony.hangup(event.providerCallId));
        return this.send(res, adapter.replyVoice('rejected'));
      }

      const result = await this.calls.inbound({
        providerCallId: event.providerCallId,
        from: event.from,
        campaignId: route.campaignId,
        product: route.product,
        providerConnectMs: event.providerConnectMs,
      });
      if (!result.duplicate) {
        // contestar y mantener al prospecto en línea (si el proveedor lo exige con una orden)
        await this.distribution.runProvider(result.call.id, 'answer', () =>
          this.telephony.answer(event.providerCallId),
        );
      }
      const outcome: VoiceOutcome = result.duplicate ? 'duplicate' : 'accepted';
      return this.send(res, adapter.replyVoice(outcome));
    }

    // 2) fin de llamada
    const ended = adapter.parseStatus(body);
    if (ended) {
      const id = await this.calls.idByProviderCallId(ended.providerCallId);
      // Si ya estaba terminada (o no la conocemos) no pasa nada: los proveedores reenvían estos avisos.
      if (id) await this.distribution.hangup(id, 'prospect');
    }

    // 3) cualquier otro evento se reconoce y se ignora
    return this.send(res, adapter.replyStatus());
  }

  private async adapter(slug: string, req: Request, body: unknown): Promise<ProviderWebhookAdapter> {
    const runtime = await this.providers.runtimeBySlug(slug);
    if (!runtime) throw new NotFoundException('Proveedor desconocido');
    if (!runtime.row.active) {
      throw new NotFoundException(`El proveedor "${slug}" no está activo`);
    }
    if (!runtime.webhook) throw new NotFoundException(`El proveedor "${slug}" no recibe webhooks`);

    // la firma se calcula con la URL pública con la que ese proveedor llama
    const url = `${runtime.cfg.publicBaseUrl ?? ''}${req.originalUrl}`;
    const rawBody: Buffer | undefined = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!runtime.webhook.verify({ url, headers: req.headers, body, rawBody })) {
      throw new ForbiddenException('Firma del webhook no válida');
    }
    return runtime.webhook;
  }

  private async runSafe(fn: () => Promise<void>) {
    try {
      await fn();
    } catch {
      // cortar una llamada que no vamos a atender es un esfuerzo, no una obligación
    }
  }

  private send(res: Response, reply: ProviderReply) {
    res.type(reply.contentType);
    return reply.body;
  }
}
