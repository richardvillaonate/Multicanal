import { signal } from '@angular/core';
import type { Socket } from 'socket.io-client';
import { micErrorText } from './voice';

export type RtcState = 'idle' | 'waiting' | 'connecting' | 'connected' | 'failed' | 'closed';

type Signal =
  | { type: 'hello' }
  | { type: 'offer'; sdp: string }
  | { type: 'answer'; sdp: string }
  | { type: 'ice'; candidate: RTCIceCandidateInit }
  | { type: 'bye' };

/**
 * Audio en vivo entre la persona que llama y el agente, de navegador a navegador (WebRTC).
 * El servidor solo reenvía los mensajes de señalización por Socket.IO; el audio no pasa por él.
 *
 * El agente es quien ofrece (offer) y el llamante responde. Cada lado avisa con «hello» cuando ya tiene su
 * micrófono listo; así no se pierde la oferta si uno de los dos tarda más en abrir la pantalla.
 * Sin servidores STUN/TURN: funciona en el mismo equipo y en la misma red local.
 */
export class RtcSession {
  readonly state = signal<RtcState>('idle');
  /** Hay micrófono propio enviando audio. */
  readonly micOn = signal(false);
  readonly muted = signal(false);
  readonly error = signal('');
  /** Volumen del otro lado (0 a 1), para mostrar que se le oye. */
  readonly remoteLevel = signal(0);

  private pc?: RTCPeerConnection;
  private local?: MediaStream;
  private pendingIce: RTCIceCandidateInit[] = [];
  private peerReady = false;
  private closed = false;
  private meter?: { ctx: AudioContext; timer: ReturnType<typeof setInterval> };
  private readonly onSignal = (p: { callId: string; data: Signal }) => {
    if (p.callId === this.callId) void this.handle(p.data);
  };

  constructor(
    private readonly socket: Socket,
    private readonly callId: string,
    /** El agente inicia la negociación. */
    private readonly initiator: boolean,
    private readonly audio: HTMLAudioElement,
  ) {}

  /** Abre el micrófono (si se puede) y se queda esperando a la otra parte. */
  async start() {
    this.socket.on('rtc:signal', this.onSignal);
    this.state.set('waiting');
    try {
      this.local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.micOn.set(true);
    } catch (err) {
      // sin micrófono se puede escuchar igual
      this.error.set(micErrorText(err));
    }
    if (this.closed) return this.releaseLocal();
    this.send({ type: 'hello' });
  }

  setMuted(muted: boolean) {
    this.muted.set(muted);
    this.local?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  /** Termina el audio (la llamada se cuelga por su propio camino). */
  close() {
    this.closed = true;
    this.socket.off('rtc:signal', this.onSignal);
    this.pc?.close();
    this.pc = undefined;
    this.releaseLocal();
    this.stopMeter();
    this.audio.srcObject = null;
    this.state.set('closed');
  }

  private send(data: Signal) {
    this.socket.emit('rtc:signal', { callId: this.callId, data });
  }

  private async handle(data: Signal) {
    if (this.closed) return;
    try {
      switch (data.type) {
        case 'hello':
          this.peerReady = true;
          if (this.initiator) await this.negotiate();
          break;
        case 'offer':
          if (!this.initiator) await this.answer(data.sdp);
          break;
        case 'answer':
          if (this.initiator && this.pc?.signalingState === 'have-local-offer') {
            await this.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
            await this.flushIce();
          }
          break;
        case 'ice':
          if (this.pc?.remoteDescription) await this.pc.addIceCandidate(data.candidate).catch(() => undefined);
          else this.pendingIce.push(data.candidate);
          break;
        case 'bye':
          break;
      }
    } catch (err) {
      this.fail((err as Error).message);
    }
  }

  private build(): RTCPeerConnection {
    this.pc?.close();
    this.pendingIce = [];
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = (e) => e.candidate && this.send({ type: 'ice', candidate: e.candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      if (this.closed || this.pc !== pc) return;
      if (pc.connectionState === 'connected') this.state.set('connected');
      else if (pc.connectionState === 'connecting') this.state.set('connecting');
      else if (pc.connectionState === 'failed') this.fail('No se pudo establecer el audio entre los dos navegadores.');
      else if (pc.connectionState === 'disconnected') this.state.set('connecting');
    };
    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      this.audio.srcObject = stream;
      void this.audio.play().catch(() => this.error.set('El navegador bloqueó el audio: haz clic en la página para escuchar.'));
      this.measure(stream);
    };
    if (this.local) {
      for (const track of this.local.getAudioTracks()) {
        track.enabled = !this.muted();
        pc.addTrack(track, this.local);
      }
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }
    return pc;
  }

  private async negotiate() {
    const pc = this.build();
    this.state.set('connecting');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.send({ type: 'offer', sdp: offer.sdp ?? '' });
  }

  private async answer(sdp: string) {
    const pc = this.build();
    this.state.set('connecting');
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await this.flushIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.send({ type: 'answer', sdp: answer.sdp ?? '' });
  }

  private async flushIce() {
    const list = this.pendingIce.splice(0);
    for (const c of list) await this.pc?.addIceCandidate(c).catch(() => undefined);
  }

  private fail(message: string) {
    this.error.set(message);
    this.state.set('failed');
  }

  private measure(stream: MediaStream) {
    this.stopMeter();
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        this.remoteLevel.set(Math.min(1, Math.sqrt(sum / data.length) * 5));
      }, 100);
      this.meter = { ctx, timer };
    } catch {
      // el indicador es opcional
    }
  }

  private stopMeter() {
    if (this.meter) {
      clearInterval(this.meter.timer);
      void this.meter.ctx.close().catch(() => undefined);
    }
    this.meter = undefined;
    this.remoteLevel.set(0);
  }

  private releaseLocal() {
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = undefined;
    this.micOn.set(false);
  }
}
