import { Directive, ElementRef, HostListener, effect, inject, input, OnDestroy, signal } from '@angular/core';
import { GameSession, WindowInput } from '../../livekit/game-session';

const editingKeys: Readonly<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Space: 32, PageUp: 33, PageDown: 34,
  End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
  Insert: 45, CapsLock: 20, ShiftLeft: 160, ShiftRight: 161, ControlLeft: 162, ControlRight: 163,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191,
  Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222, IntlBackslash: 226,
  NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111,
  NumpadEnter: 232,
};

function virtualKey(code: string): number | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^Numpad[0-9]$/.test(code)) return 96 + Number(code.slice(6));
  if (/^F([1-9]|1[0-2])$/.test(code) && code !== 'F8') return 111 + Number(code.slice(1));
  return editingKeys[code];
}

@Directive({ selector: 'video[jayWindowControl]', standalone: true, exportAs: 'jayWindowControl' })
export class WindowControlDirective implements OnDestroy {
  readonly jayWindowControl = input.required<GameSession | null>();
  readonly videoAvailable = input.required<boolean>();
  private readonly video = inject(ElementRef<HTMLVideoElement>).nativeElement;
  private point = { x: 0, y: 0 };
  private pending?: WindowInput;
  private frame = 0;
  private readonly keys = new Map<string, number>();
  readonly lockError = signal('');
  private locked = false;
  private relativeFrame = 0;
  private dx = 0;
  private dy = 0;
  private mouseButtons = 0;

  constructor() {
    effect(() => {
      const game = this.jayWindowControl();
      if (!game || game.phase() !== 'playing' || game.paused() || !this.videoAvailable()) {
        this.releaseControl();
        this.video.blur();
      }
    });
  }

  private active(): GameSession | undefined {
    const game = this.jayWindowControl();
    return game?.windowControl() && game.phase() === 'playing' && !game.paused() && this.videoAvailable()
      ? game : undefined;
  }

  async captureMouse(): Promise<void> {
    if (!this.active()) return;
    this.lockError.set('');
    this.video.focus({ preventScroll: true });
    try {
      await this.video.requestPointerLock();
    } catch {
      this.onLockError();
    }
  }

  @HostListener('document:pointerlockerror')
  onLockError(): void {
    if (this.active()) this.lockError.set('O navegador não capturou o mouse. Clique em Capturar mouse novamente.');
  }

  @HostListener('document:pointerlockchange')
  onLockChange(): void {
    const locked = document.pointerLockElement === this.video;
    if (!locked && this.locked) this.releaseControl();
    this.locked = locked;
    this.jayWindowControl()?.mouseLocked.set(locked);
  }

  @HostListener('document:mousemove', ['$event'])
  relativeMove(event: MouseEvent): void {
    if (!this.locked || !this.active()) return;
    this.dx += event.movementX;
    this.dy += event.movementY;
    if (!this.relativeFrame) this.relativeFrame = requestAnimationFrame(() => this.flushRelative());
  }

  private flushRelative(scroll = 0): void {
    cancelAnimationFrame(this.relativeFrame);
    this.relativeFrame = 0;
    const clamp = (delta: number) => Math.trunc(Math.max(-512, Math.min(512, delta)));
    this.active()?.sendWindowInput({
      kind: 'relative', dx: clamp(this.dx), dy: clamp(this.dy), buttons: this.mouseButtons, scroll,
    });
    this.dx = this.dy = 0;
  }

  sendEscape(): void {
    const game = this.active();
    if (!game) return;
    this.video.focus({ preventScroll: true });
    game.sendWindowInput({ kind: 'key', key: 27, down: true });
    game.sendWindowInput({ kind: 'key', key: 27, down: false });
  }

  private videoPoint(event: MouseEvent): { x: number; y: number } | undefined {
    const rect = this.video.getBoundingClientRect();
    const { videoWidth, videoHeight } = this.video;
    if (!videoWidth || !videoHeight) return;
    const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    if (!width || !height) return;
    const x = (event.clientX - rect.left - (rect.width - width) / 2) / width;
    const y = (event.clientY - rect.top - (rect.height - height) / 2) / height;
    if (x < 0 || y < 0 || x >= 1 || y >= 1) return;
    return { x: Math.floor(x * 10000), y: Math.floor(y * 10000) };
  }

  @HostListener('pointerdown', ['$event'])
  press(event: PointerEvent): void {
    const game = this.active();
    if (!game) return;
    if (this.locked) {
      event.preventDefault();
      if (this.relativeFrame) this.flushRelative();
      this.mouseButtons = event.buttons & 31;
      this.flushRelative();
      return;
    }
    if (!this.videoPoint(event)) return;
    this.video.focus({ preventScroll: true });
    if (game.relativeOnly()) return;
    this.video.setPointerCapture(event.pointerId);
    event.preventDefault();
    this.pointer(event, true);
  }

  @HostListener('pointerup', ['$event'])
  release(event: PointerEvent): void {
    if (this.locked) {
      if (this.relativeFrame) this.flushRelative();
      this.mouseButtons = event.buttons & 31;
      this.flushRelative();
      return;
    }
    this.pointer(event, true);
  }

  @HostListener('pointermove', ['$event'])
  move(event: PointerEvent): void {
    if (document.activeElement === this.video) this.pointer(event, false);
  }

  private pointer(event: PointerEvent, immediate: boolean): void {
    const game = this.active();
    if (!game || this.locked || game.relativeOnly()) return;
    const point = this.videoPoint(event);
    if (!point && !immediate) return;
    this.point = point ?? this.point;
    const command: WindowInput = {
      kind: 'pointer', ...this.point, buttons: point ? event.buttons & 31 : 0, scroll: 0,
    };
    if (immediate) {
      this.cancelMove();
      game.sendWindowInput(command);
    } else {
      this.pending = command;
      if (!this.frame) {
        this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          if (this.pending) this.active()?.sendWindowInput(this.pending);
          this.pending = undefined;
        });
      }
    }
  }

  @HostListener('wheel', ['$event'])
  wheel(event: WheelEvent): void {
    const game = this.active();
    if (game && this.locked && event.deltaY) {
      event.preventDefault();
      this.flushRelative(-Math.sign(event.deltaY));
      return;
    }
    const point = this.videoPoint(event);
    if (!game || !point || document.activeElement !== this.video || !event.deltaY) return;
    event.preventDefault();
    this.cancelMove();
    game.sendWindowInput({
      kind: 'pointer', ...point, buttons: event.buttons & 31, scroll: -Math.sign(event.deltaY),
    });
  }

  @HostListener('keydown', ['$event'])
  keyDown(event: KeyboardEvent): void {
    const game = this.active();
    if (!game || event.code === 'Escape' || event.altKey || event.metaKey) return;
    const key = virtualKey(event.code);
    const printable = event.key.length === 1 && event.key.charCodeAt(0) >= 32;
    if (key === undefined && !printable) return;
    event.preventDefault();
    event.stopPropagation();
    if (printable && key === undefined && !event.ctrlKey) {
      game.sendWindowInput({ kind: 'text', char: event.key.charCodeAt(0) });
    } else if (key !== undefined) {
      this.keys.set(event.code, key);
      game.sendWindowInput({ kind: 'key', key, down: true });
    }
  }

  @HostListener('keyup', ['$event'])
  keyUp(event: KeyboardEvent): void {
    const key = this.keys.get(event.code);
    if (key === undefined) return;
    this.keys.delete(event.code);
    event.stopPropagation();
    this.active()?.sendWindowInput({ kind: 'key', key, down: false });
  }

  @HostListener('contextmenu', ['$event'])
  menu(event: MouseEvent): void {
    if (this.active()) event.preventDefault();
  }

  @HostListener('pointercancel')
  @HostListener('window:blur')
  @HostListener('blur')
  releaseControl(): void {
    this.cancelMove();
    cancelAnimationFrame(this.relativeFrame);
    this.relativeFrame = this.dx = this.dy = this.mouseButtons = 0;
    this.keys.clear();
    this.jayWindowControl()?.sendWindowInput({ kind: 'release' });
    if (document.pointerLockElement === this.video) document.exitPointerLock();
  }

  private cancelMove(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.pending = undefined;
  }

  ngOnDestroy(): void {
    this.releaseControl();
  }
}
