import { fakeAsync, tick } from '@angular/core/testing';
import { Room, RoomEvent } from 'livekit-client';
import { GameSession } from './game-session';

describe('GameSession', () => {
  const guest = { identity: 'viewer-abc123', name: 'Player' };
  const other = { identity: 'viewer-fed456', name: 'Player' };
  const host = { identity: 'publisher', name: 'Host' };
  const channel = 'jayshare.game.v1';
  const request = '11111111-2222-3333-4444-555555555555';
  const state = { type: 'state', seq: 2, buttons: 17, request };

  function setup(isHost: boolean, sharedWindow = false) {
    const publishData = jasmine.createSpy('publishData').and.resolveTo();
    const events = new Map<string, (...args: unknown[]) => void>();
    const room = {
      name: '123456ABCD',
      localParticipant: { identity: isHost ? 'publisher' : guest.identity, publishData },
      remoteParticipants: new Map([guest, other, host].map(user => [user.identity, user])),
      on: (event: string, handler: (...args: unknown[]) => void) => events.set(event, handler),
      off: (event: string) => events.delete(event),
    } as unknown as Room;
    const game = new GameSession(room, isHost, sharedWindow);
    function receive(sender: typeof guest, data: object) {
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      events.get(RoomEvent.DataReceived)?.(bytes, sender, undefined, channel);
    }
    return { game, events, publishData, receive };
  }

  it('accepts only the approved participant and fresh valid button states', () => {
    const { game, receive, events } = setup(true);
    const socket = jasmine.createSpyObj<WebSocket>('local', ['send', 'close']);
    const socketType = spyOn(window, 'WebSocket').and.returnValue(socket);
    Object.assign(socketType, { OPEN: 1 });
    Object.assign(socket, { readyState: 1 });
    receive(guest, { type: 'request', request });
    receive(guest, state);
    expect(socketType).not.toHaveBeenCalled();
    game.approve();
    receive(guest, state);
    socket.onmessage?.(new MessageEvent('message', { data: 'ready' }));
    expect(game.phase()).toBe('pairing');
    expect(socket.send).not.toHaveBeenCalled();
    socket.onmessage?.(new MessageEvent('message', { data: 'offered' }));
    socket.onmessage?.(new MessageEvent('message', { data: 'approved' }));
    socket.onmessage?.(new MessageEvent('message', { data: 'ready' }));
    receive(other, state);
    receive(guest, { ...state, request: crypto.randomUUID() });
    receive(guest, { ...state, buttons: 256 });
    receive(guest, {
      type: 'window', request, seq: 1, input: { kind: 'pointer', x: 5000, y: 5000, buttons: 1, scroll: 0 },
    });
    expect(socket.send).not.toHaveBeenCalled();
    receive(guest, state);
    receive(guest, { ...state, seq: 1 });
    expect(socket.send).toHaveBeenCalledOnceWith(Uint8Array.of(17));
    events.get(RoomEvent.ParticipantDisconnected)?.(guest);
    expect(socket.close).toHaveBeenCalled();
    receive(guest, { ...state, seq: 3 });
    expect(socket.send).toHaveBeenCalledTimes(1);
    game.destroy();
  });

  it('requires the matching grant and cancels a turn on reconnect', () => {
    const { game, receive, events, publishData } = setup(false);
    game.request();
    const id = game.peer()!.request;
    receive(other, { type: 'grant', request: id });
    receive(host, { type: 'grant', request });
    expect(game.phase()).toBe('pending');
    receive(host, { type: 'preparing', request: id });
    expect(game.phase()).toBe('pairing');
    receive(host, { type: 'grant', request: id });
    game.setButtons(5);
    expect(game.buttons()).toBe(5);
    expect(publishData.calls.mostRecent().args[1].destinationIdentities).toEqual(['publisher']);
    events.get(RoomEvent.Reconnecting)?.();
    expect(game.buttons()).toBe(0);
    expect(game.phase()).toBe('idle');
    game.destroy();
  });

  it('forwards window input only to the authorized window session', () => {
    const { game, receive } = setup(true, true);
    const socket = jasmine.createSpyObj<WebSocket>('local', ['send', 'close']);
    const socketType = spyOn(window, 'WebSocket').and.returnValue(socket);
    Object.assign(socketType, { OPEN: 1 });
    Object.assign(socket, { readyState: 1 });
    const pointer = {
      type: 'window', request, seq: 1,
      input: { kind: 'pointer', x: 5000, y: 7500, buttons: 2, scroll: -1 },
    };
    receive(guest, { type: 'request', request });
    game.approve();
    receive(guest, pointer);
    for (const data of ['offered', 'approved', 'ready']) {
      socket.onmessage?.(new MessageEvent('message', { data }));
    }
    receive(other, pointer);
    receive(guest, { ...pointer, input: { ...pointer.input, x: 10001 } });
    expect(socket.send).not.toHaveBeenCalled();
    receive(guest, pointer);
    receive(guest, { ...pointer, seq: 2, input: { kind: 'key', key: 65, down: true } });
    expect(socket.send.calls.allArgs()).toEqual([
      [Uint8Array.of(1, 19, 136, 29, 76, 2, 255)],
      [Uint8Array.of(2, 65, 1)],
    ]);
    game.stop();
    receive(guest, { ...pointer, seq: 3 });
    expect(socket.send).toHaveBeenCalledTimes(2);
    expect(socket.close).toHaveBeenCalled();
    game.destroy();
  });

  it('forwards Space, W and relative mouse motion for screen capture', () => {
    const { game, receive } = setup(true);
    const socket = jasmine.createSpyObj<WebSocket>('local', ['send', 'close']);
    const socketType = spyOn(window, 'WebSocket').and.returnValue(socket);
    Object.assign(socketType, { OPEN: 1 });
    Object.assign(socket, { readyState: 1 });
    receive(guest, { type: 'request', request });
    game.approve();
    for (const data of ['offered', 'approved', 'ready']) {
      socket.onmessage?.(new MessageEvent('message', { data }));
    }
    expect(game.relativeOnly()).toBeTrue();
    const packet = { type: 'window', request };
    receive(guest, { ...packet, seq: 1, input: { kind: 'key', key: 32, down: true } });
    receive(guest, { ...packet, seq: 2, input: { kind: 'key', key: 87, down: true } });
    receive(guest, { ...packet, seq: 3, input: { kind: 'relative', dx: -30, dy: 50, buttons: 2, scroll: -1 } });
    expect(socket.send.calls.allArgs()).toEqual([
      [Uint8Array.of(2, 32, 1)], [Uint8Array.of(2, 87, 1)], [Uint8Array.of(5, 255, 226, 0, 50, 2, 255)],
    ]);
    game.destroy();
  });

  it('expires unanswered requests and ignores late grants', fakeAsync(() => {
    const { game, receive } = setup(false);
    game.request();
    const id = game.peer()!.request;
    tick(60001);
    receive(host, { type: 'preparing', request: id });
    receive(host, { type: 'grant', request: id });
    expect(game.phase()).toBe('idle');
    game.destroy();
  }));

  it('pauses input without ending the turn and resumes after the host returns', () => {
    const { game, receive, publishData } = setup(false);
    game.request();
    const id = game.peer()!.request;
    receive(host, { type: 'preparing', request: id });
    receive(host, { type: 'grant', request: id, windowControl: true });
    game.setButtons(1);
    receive(host, { type: 'pause', request: id });
    expect(game.phase()).toBe('playing');
    expect(game.paused()).toBeTrue();
    expect(game.buttons()).toBe(0);
    publishData.calls.reset();
    game.sendWindowInput({ kind: 'key', key: 65, down: true });
    expect(publishData).not.toHaveBeenCalled();
    game.sendWindowInput({ kind: 'release' });
    expect(publishData).toHaveBeenCalledTimes(1);
    receive(host, { type: 'resume', request: id });
    game.sendWindowInput({ kind: 'key', key: 65, down: true });
    expect(publishData).toHaveBeenCalledTimes(2);
    receive(host, { type: 'stop', request: id, notice: 'A janela foi fechada.' });
    expect(game.phase()).toBe('idle');
    expect(game.notice()).toBe('A janela foi fechada.');
    game.destroy();
  });
});
