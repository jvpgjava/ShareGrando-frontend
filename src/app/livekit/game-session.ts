import { signal } from '@angular/core';
import { RemoteParticipant, Room, RoomEvent } from 'livekit-client';

const topic = 'jayshare.game.v1';
const publisher = 'publisher';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Peer {
  identity: string;
  name: string;
  request: string;
}

type Phase = 'idle' | 'pending' | 'pairing' | 'playing';
export type WindowInput =
  | { kind: 'pointer'; x: number; y: number; buttons: number; scroll: number }
  | { kind: 'relative'; dx: number; dy: number; buttons: number; scroll: number }
  | { kind: 'key'; key: number; down: boolean }
  | { kind: 'text'; char: number }
  | { kind: 'release' };

type Message = { type: 'request' | 'preparing' | 'ack' | 'pause' | 'resume'; request: string }
  | { type: 'stop'; request: string; notice?: string }
  | { type: 'grant'; request: string; windowControl: boolean; relativeOnly: boolean }
  | { type: 'window'; request: string; seq: number; input: WindowInput }
  | { type: 'state'; request: string; seq: number; buttons: number };

function inRange(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function windowPacket(input: WindowInput): Uint8Array {
  if (input.kind === 'release') return Uint8Array.of(4, 0);
  if (input.kind === 'pointer') {
    return Uint8Array.of(1, input.x >> 8, input.x, input.y >> 8, input.y, input.buttons, input.scroll);
  }
  if (input.kind === 'relative') {
    return Uint8Array.of(5, input.dx >> 8, input.dx, input.dy >> 8, input.dy, input.buttons, input.scroll);
  }
  return input.kind === 'key'
    ? Uint8Array.of(2, input.key, Number(input.down))
    : Uint8Array.of(3, input.char >> 8, input.char);
}

function decode(payload: Uint8Array): Message | null {
  if (payload.length > 512) return null;
  try {
    const msg = JSON.parse(decoder.decode(payload));
    if (typeof msg?.request !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.request)) return null;
    if (msg.type === 'state') {
      return Number.isSafeInteger(msg.seq) && msg.seq > 0 &&
        Number.isInteger(msg.buttons) && msg.buttons >= 0 && msg.buttons <= 255 ? msg : null;
    }
    if (msg.type === 'window') {
      const command = msg.input;
      if (!Number.isSafeInteger(msg.seq) || msg.seq <= 0) return null;
      if (command?.kind === 'release') return msg;
      if (command?.kind === 'pointer' && inRange(command.x, 0, 10000) &&
          inRange(command.y, 0, 10000) && inRange(command.buttons, 0, 31) &&
          inRange(command.scroll, -3, 3)) return msg;
      if (command?.kind === 'relative' && inRange(command.dx, -512, 512) &&
          inRange(command.dy, -512, 512) && inRange(command.buttons, 0, 31) &&
          inRange(command.scroll, -3, 3)) return msg;
      if (command?.kind === 'key' && inRange(command.key, 0, 255) &&
          typeof command.down === 'boolean') return msg;
      if (command?.kind === 'text' && inRange(command.char, 32, 65533)) return msg;
      return null;
    }
    if (msg.type === 'grant') {
      return { ...msg, windowControl: msg.windowControl === true, relativeOnly: msg.relativeOnly === true };
    }
    if (msg.type === 'stop') {
      const notice = typeof msg.notice === 'string' ? msg.notice.slice(0, 160) : undefined;
      return { type: 'stop', request: msg.request, notice };
    }
    return ['request', 'preparing', 'ack', 'pause', 'resume'].includes(msg.type) ? msg : null;
  } catch {
    return null;
  }
}

export class GameSession {
  readonly phase = signal<Phase>('idle');
  readonly peer = signal<Peer | null>(null);
  readonly notice = signal('');
  readonly buttons = signal(0);
  readonly setup = signal<'connecting' | 'offered' | 'approved'>('connecting');
  readonly windowControl = signal(false);
  readonly relativeOnly = signal(false);
  readonly mouseLocked = signal(false);
  readonly paused = signal(false);
  private bridge?: WebSocket;
  private timeout?: number;
  private heartbeat?: number;
  private seq = 0;
  private lastAck = 0;
  private lastPacket = 0;

  constructor(
    private readonly room: Room,
    readonly host: boolean,
    readonly sharedWindow = false,
  ) {
    room.on(RoomEvent.DataReceived, this.receive);
    room.on(RoomEvent.ParticipantDisconnected, this.departed);
    room.on(RoomEvent.Reconnecting, this.interrupted);
    room.on(RoomEvent.Disconnected, this.interrupted);
    window.addEventListener('pagehide', this.interrupted);
  }

  get playerId(): string {
    return (this.host ? this.peer()?.identity : this.room.localParticipant.identity)
      ?.replace(/^viewer-/, '').slice(0, 6).toUpperCase() ?? '';
  }

  request(): void {
    if (this.host || this.peer()) return;
    const peer = { identity: publisher, name: 'Apresentador', request: crypto.randomUUID() };
    this.waitForApproval(peer);
    this.send(peer, { type: 'request', request: peer.request });
  }

  private waitForApproval(peer: Peer): void {
    this.peer.set(peer);
    this.phase.set('pending');
    this.notice.set('');
    this.expireAfter(60000, 'O pedido expirou.');
  }

  private expireAfter(ms: number, notice: string): void {
    window.clearTimeout(this.timeout);
    this.timeout = window.setTimeout(() => this.stop(notice), ms);
  }

  approve(): void {
    const peer = this.peer();
    if (!this.host || !peer || this.phase() !== 'pending') return;
    this.phase.set('pairing');
    this.setup.set('connecting');
    this.expireAfter(15000, 'Não conectou ao app. Abra a versão atual do Jayshare Game neste PC e permita o acesso à rede local.');
    try {
      const bridge = new WebSocket('ws://127.0.0.1:17642/game/v5');
      this.bridge = bridge;
      bridge.onopen = () => {
        if (this.bridge === bridge) {
          bridge.send(JSON.stringify({
            name: peer.name, id: this.playerId, room: this.room.name, relativeOnly: !this.sharedWindow,
          }));
        }
      };
      bridge.onmessage = (event) => {
        if (this.bridge !== bridge) return;
        if (this.phase() === 'playing' && (event.data === 'paused' || event.data === 'resumed')) {
          const paused = event.data === 'paused';
          this.paused.set(paused);
          this.send(peer, { type: paused ? 'pause' : 'resume', request: peer.request });
          return;
        }
        if (this.phase() !== 'pairing') return;
        if (event.data === 'offered' && this.setup() === 'connecting') {
          this.setup.set('offered');
          this.expireAfter(60000, 'O pedido expirou. Selecione e confirme a janela no Jayshare Game.');
          this.send(peer, { type: 'preparing', request: peer.request });
        } else if (event.data === 'approved' && this.setup() === 'offered') {
          this.setup.set('approved');
        } else if (event.data === 'ready' && this.setup() === 'approved') {
          this.play();
          this.windowControl.set(true);
          this.relativeOnly.set(!this.sharedWindow);
          this.send(peer, {
            type: 'grant', request: peer.request, windowControl: true, relativeOnly: !this.sharedWindow,
          });
        }
      };
      bridge.onclose = (event) => {
        if (this.bridge !== bridge) return;
        if (event.code === 4001) {
          this.stop('A janela do jogo foi fechada ou ficou fora de foco por mais de 20 segundos.');
        } else if (event.code === 4002) {
          this.stop('O Windows bloqueou o comando. Abra o jogo sem executar como administrador.');
        } else if (event.code === 4003) {
          this.stop(this.phase() === 'playing'
            ? 'O convidado parou de enviar comandos.'
            : 'O jogo não ficou em primeiro plano a tempo.');
        } else if (event.code === 1011) {
          this.stop('O aplicativo Windows encontrou um erro ao aplicar o comando.');
        } else if (this.phase() === 'pairing' && this.setup() === 'connecting') {
          this.stop('Abra a versão atual do Jayshare Game neste PC e permita o acesso à rede local no navegador.');
        } else {
          this.stop('O controle foi encerrado no aplicativo.');
        }
      };
    } catch {
      this.stop('Permita a conexão local do Jayshare Game no navegador.');
    }
  }

  private readonly receive = (
    payload: Uint8Array,
    sender?: RemoteParticipant,
    _kind?: unknown,
    channel?: string,
  ): void => {
    if (channel !== topic || !sender || this.room.remoteParticipants.get(sender.identity) !== sender) return;
    const msg = decode(payload);
    if (!msg) return;
    const peer = this.peer();
    if (this.host && msg.type === 'request' && sender.identity.startsWith('viewer-')) {
      const guest = {
        identity: sender.identity,
        name: sender.name?.trim().slice(0, 60) || 'Convidado',
        request: msg.request,
      };
      if (!peer) this.waitForApproval(guest);
      else if (peer.request !== msg.request || peer.identity !== guest.identity) {
        this.send(guest, { type: 'stop', request: msg.request });
      }
      return;
    }
    if (!peer || peer.identity !== sender.identity || peer.request !== msg.request) return;
    if (msg.type === 'stop') {
      this.stop((!this.host && msg.notice) ||
        (this.phase() === 'playing' ? 'Controle devolvido.' : 'Pedido encerrado.'), false);
    } else if (!this.host && msg.type === 'preparing' && this.phase() === 'pending') {
      this.phase.set('pairing');
      this.expireAfter(65000, 'O anfitrião não abriu o jogo a tempo.');
    } else if (!this.host && msg.type === 'grant' && this.phase() === 'pairing') {
      this.windowControl.set(msg.windowControl);
      this.relativeOnly.set(msg.relativeOnly);
      this.play();
    } else if (this.phase() === 'playing') {
      if (!this.host && msg.type === 'ack') this.lastPacket = performance.now();
      if (!this.host && (msg.type === 'pause' || msg.type === 'resume')) {
        this.paused.set(msg.type === 'pause');
        this.buttons.set(0);
      }
      if (this.host && (msg.type === 'state' || (msg.type === 'window' && this.windowControl() &&
          !(this.relativeOnly() && msg.input.kind === 'pointer'))) &&
          msg.seq > this.seq &&
          this.bridge?.readyState === WebSocket.OPEN) {
        this.seq = msg.seq;
        this.lastPacket = performance.now();
        if (this.bridge.bufferedAmount > 256) {
          this.stop('O app do jogo parou de responder.');
          return;
        }
        this.bridge.send(msg.type === 'state' ? Uint8Array.of(msg.buttons) : windowPacket(msg.input));
        if (this.lastPacket - this.lastAck >= 500) {
          this.lastAck = this.lastPacket;
          this.send(peer, { type: 'ack', request: peer.request });
        }
      }
    }
  };

  private play(): void {
    window.clearTimeout(this.timeout);
    this.phase.set('playing');
    this.seq = 0;
    this.lastAck = 0;
    this.lastPacket = performance.now();
    this.heartbeat = window.setInterval(() => {
      if (performance.now() - this.lastPacket > 12000) {
        this.stop('A conexão do controle caiu.');
      } else if (!this.host) {
        this.sendButtons();
      }
    }, this.host ? 500 : 100);
    if (!this.host) this.sendButtons();
  }

  setButtons(buttons: number): void {
    if (this.host || this.phase() !== 'playing' || this.paused() || this.buttons() === buttons) return;
    this.buttons.set(buttons);
    this.sendButtons();
  }

  sendWindowInput(input: WindowInput): void {
    const peer = this.peer();
    if (this.host || !peer || this.phase() !== 'playing' || !this.windowControl() ||
        (this.paused() && input.kind !== 'release') ||
        (this.relativeOnly() && input.kind === 'pointer')) return;
    this.send(peer, { type: 'window', request: peer.request, seq: ++this.seq, input });
  }

  private sendButtons(): void {
    const peer = this.peer();
    if (peer) this.send(peer, {
      type: 'state', request: peer.request, seq: ++this.seq, buttons: this.buttons(),
    });
  }

  private send(peer: Peer, message: Message): void {
    void this.room.localParticipant.publishData(encoder.encode(JSON.stringify(message)), {
      topic, reliable: true, destinationIdentities: [peer.identity],
    }).catch(() => {
      if (peer === this.peer()) this.stop('Falha ao enviar o comando.', false);
    });
  }

  stop(message = '', notify = true): void {
    const peer = this.peer();
    this.peer.set(null);
    this.phase.set('idle');
    this.notice.set(message);
    window.clearTimeout(this.timeout);
    window.clearInterval(this.heartbeat);
    this.buttons.set(0);
    this.windowControl.set(false);
    this.relativeOnly.set(false);
    this.mouseLocked.set(false);
    this.paused.set(false);
    this.bridge?.close();
    this.bridge = undefined;
    if (peer && notify) {
      this.send(peer, { type: 'stop', request: peer.request, notice: this.host ? message : undefined });
    }
  }

  private readonly departed = (participant: RemoteParticipant) => {
    if (participant.identity === this.peer()?.identity) this.interrupted();
  };
  private readonly interrupted = () => this.stop('Controle desconectado.', false);

  destroy(): void {
    this.stop();
    this.room.off(RoomEvent.DataReceived, this.receive);
    this.room.off(RoomEvent.ParticipantDisconnected, this.departed);
    this.room.off(RoomEvent.Reconnecting, this.interrupted);
    this.room.off(RoomEvent.Disconnected, this.interrupted);
    window.removeEventListener('pagehide', this.interrupted);
  }
}
