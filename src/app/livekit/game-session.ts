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
type Message = { type: 'request' | 'grant' | 'stop' | 'ack'; request: string }
  | { type: 'state'; request: string; seq: number; buttons: number };

function decode(payload: Uint8Array): Message | null {
  if (payload.length > 256) return null;
  try {
    const msg = JSON.parse(decoder.decode(payload));
    if (typeof msg?.request !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.request)) return null;
    if (msg.type === 'state') {
      return Number.isSafeInteger(msg.seq) && msg.seq > 0 &&
        Number.isInteger(msg.buttons) && msg.buttons >= 0 && msg.buttons <= 255 ? msg : null;
    }
    return ['request', 'grant', 'stop', 'ack'].includes(msg.type) ? msg : null;
  } catch {
    return null;
  }
}

export class GameSession {
  readonly phase = signal<Phase>('idle');
  readonly peer = signal<Peer | null>(null);
  readonly notice = signal('');
  readonly buttons = signal(0);
  private bridge?: WebSocket;
  private timeout?: number;
  private heartbeat?: number;
  private seq = 0;
  private lastAck = 0;
  private lastPacket = 0;

  constructor(private readonly room: Room, readonly host: boolean) {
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
    this.timeout = window.setTimeout(() => this.stop('O pedido expirou.'), 60000);
  }

  approve(): void {
    const peer = this.peer();
    if (!this.host || !peer || this.phase() !== 'pending') return;
    this.phase.set('pairing');
    try {
      const bridge = new WebSocket('ws://127.0.0.1:17642/game');
      this.bridge = bridge;
      bridge.onopen = () => {
        if (this.bridge === bridge) {
          bridge.send(JSON.stringify({ name: peer.name, id: this.playerId, room: this.room.name }));
        }
      };
      bridge.onmessage = (event) => {
        if (this.bridge !== bridge || event.data !== 'ready' || this.phase() !== 'pairing') return;
        this.play();
        this.send(peer, { type: 'grant', request: peer.request });
      };
      bridge.onclose = () => {
        if (this.bridge !== bridge) return;
        this.stop(this.phase() === 'pairing'
          ? 'Abra o Jayshare Game no Windows e confirme o pedido no aplicativo.'
          : 'Controle retomado. Seu amigo pode fazer outro pedido.');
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
      this.stop(this.phase() === 'playing' ? 'Controle devolvido.' : 'Pedido encerrado.', false);
    } else if (!this.host && msg.type === 'grant' && this.phase() === 'pending') {
      this.play();
    } else if (this.phase() === 'playing') {
      if (!this.host && msg.type === 'ack') this.lastPacket = performance.now();
      if (this.host && msg.type === 'state' && msg.seq > this.seq &&
          this.bridge?.readyState === WebSocket.OPEN) {
        this.seq = msg.seq;
        this.lastPacket = performance.now();
        if (this.bridge.bufferedAmount > 16) {
          this.stop('O app do jogo parou de responder.');
          return;
        }
        this.bridge.send(Uint8Array.of(msg.buttons));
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
    this.lastPacket = performance.now();
    this.heartbeat = window.setInterval(() => {
      if (performance.now() - this.lastPacket > 3000) {
        this.stop('A conexão do controle caiu.');
      } else if (!this.host) {
        this.sendButtons();
      }
    }, this.host ? 500 : 100);
    if (!this.host) this.sendButtons();
  }

  setButtons(buttons: number): void {
    if (this.host || this.phase() !== 'playing' || this.buttons() === buttons) return;
    this.buttons.set(buttons);
    this.sendButtons();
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
    this.bridge?.close();
    this.bridge = undefined;
    if (peer && notify) this.send(peer, { type: 'stop', request: peer.request });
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
