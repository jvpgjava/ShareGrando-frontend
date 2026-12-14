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

  function setup(isHost: boolean) {
    const publishData = jasmine.createSpy('publishData').and.resolveTo();
    const events = new Map<string, (...args: unknown[]) => void>();
    const room = {
      name: '123456ABCD',
      localParticipant: { identity: isHost ? 'publisher' : guest.identity, publishData },
      remoteParticipants: new Map([guest, other, host].map(user => [user.identity, user])),
      on: (event: string, handler: (...args: unknown[]) => void) => events.set(event, handler),
      off: (event: string) => events.delete(event),
    } as unknown as Room;
    const game = new GameSession(room, isHost);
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
    expect(socket.send).not.toHaveBeenCalled();
    socket.onmessage?.(new MessageEvent('message', { data: 'ready' }));
    receive(other, state);
    receive(guest, { ...state, request: crypto.randomUUID() });
    receive(guest, { ...state, buttons: 256 });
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
    receive(host, { type: 'grant', request: id });
    game.setButtons(5);
    expect(game.buttons()).toBe(5);
    expect(publishData.calls.mostRecent().args[1].destinationIdentities).toEqual(['publisher']);
    events.get(RoomEvent.Reconnecting)?.();
    expect(game.buttons()).toBe(0);
    expect(game.phase()).toBe('idle');
    game.destroy();
  });

  it('expires unanswered requests and ignores late grants', fakeAsync(() => {
    const { game, receive } = setup(false);
    game.request();
    const id = game.peer()!.request;
    tick(60001);
    receive(host, { type: 'grant', request: id });
    expect(game.phase()).toBe('idle');
    game.destroy();
  }));
});
