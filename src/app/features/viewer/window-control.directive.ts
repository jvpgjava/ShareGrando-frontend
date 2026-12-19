import { Directive, ElementRef, HostListener, effect, inject, input, OnDestroy } from '@angular/core';
import { GameSession, WindowInput } from '../../livekit/game-session';

const editingKeys: Readonly<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Space: 32, PageUp: 33, PageDown: 34,
  End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

function virtualKey(code: string): number | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  return editingKeys[code];
}

@Directive({ selector: 'video[jayWindowControl]', standalone: true })
export class WindowControlDirective implements OnDestroy {
  readonly jayWindowControl = input.required<GameSession | null>();
  readonly videoAvailable = input.required<boolean>();
  private readonly video = inject(ElementRef<HTMLVideoElement>).nativeElement;
  private point = { x: 0, y: 0 };
  private pending?: WindowInput;
  private frame = 0;
  private readonly keys = new Map<string, number>();

  constructor() {
    effect(() => {
      if (this.jayWindowControl()?.paused() || !this.videoAvailable()) {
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
    if (!this.active() || !this.videoPoint(event)) return;
    this.video.focus({ preventScroll: true });
    this.video.setPointerCapture(event.pointerId);
    event.preventDefault();
    this.pointer(event, true);
  }

  @HostListener('pointerup', ['$event'])
  release(event: PointerEvent): void {
    this.pointer(event, true);
  }

  @HostListener('pointermove', ['$event'])
  move(event: PointerEvent): void {
    if (document.activeElement === this.video) this.pointer(event, false);
  }

  private pointer(event: PointerEvent, immediate: boolean): void {
    const game = this.active();
    if (!game) return;
    const point = this.videoPoint(event);
    if (!point && !immediate) return;
    this.point = point ?? this.point;
    const command: WindowInput = {
      kind: 'pointer', ...this.point, buttons: point ? event.buttons & 7 : 0, scroll: 0,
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
    const point = this.videoPoint(event);
    if (!game || !point || document.activeElement !== this.video || !event.deltaY) return;
    event.preventDefault();
    this.cancelMove();
    game.sendWindowInput({
      kind: 'pointer', ...point, buttons: event.buttons & 7, scroll: -Math.sign(event.deltaY),
    });
  }

  @HostListener('keydown', ['$event'])
  keyDown(event: KeyboardEvent): void {
    const game = this.active();
    if (!game || event.code === 'Escape' || event.ctrlKey || event.altKey || event.metaKey) return;
    const key = virtualKey(event.code);
    const printable = event.key.length === 1 && event.key.charCodeAt(0) >= 32;
    if (key === undefined && !printable) return;
    event.preventDefault();
    event.stopPropagation();
    if (printable && (key === undefined || event.shiftKey || event.key.charCodeAt(0) > 127)) {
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
    this.keys.clear();
    this.jayWindowControl()?.sendWindowInput({ kind: 'release' });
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
