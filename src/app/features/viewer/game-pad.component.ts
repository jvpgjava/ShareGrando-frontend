import { Component, HostListener, OnDestroy, effect, input, output } from '@angular/core';
import { GameSession } from '../../livekit/game-session';

// Wire order shared with Jayshare Game on Windows.
const keys = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'KeyZ', 'KeyX', 'KeyC', 'KeyV'];
const aliases = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const padButtons = [12, 14, 13, 15, 0, 1, 2, 3];

@Component({
  selector: 'jay-game-pad',
  standalone: true,
  styleUrl: './game-pad.component.scss',
  template: `
    @let session = game();
    <div class="turn" aria-live="polite">
      @switch (session.phase()) {
        @case ('idle') {
          @if (session.notice()) { <span>{{ session.notice() }}</span> }
          @if (videoAvailable()) {
            <button (click)="session.request()">Pedir controle</button>
          }
        }
        @case ('pending') {
          <span>Pedido #{{ session.playerId }} · Aguardando</span>
          <button (click)="session.stop()">Cancelar</button>
        }
        @case ('pairing') {
          <span>O anfitrião está preparando o jogo</span>
          <button (click)="session.stop()">Cancelar</button>
        }
        @case ('playing') {
          @if (session.paused()) {
            <span>Controle pausado. Aguardando a janela do anfitrião.</span>
          } @else {
            @if (session.windowControl() && session.mouseLocked()) {
              <span>Mouse capturado · Esc solta o mouse</span>
            } @else if (session.windowControl()) {
              @if (mouseError()) { <span role="status">{{ mouseError() }}</span> }
              <button (click)="captureMouse.emit()">Capturar mouse</button>
              <button (click)="sendEscape.emit()">Enviar Esc ao jogo</button>
            } @else {
              <span class="hint">Setas ou WASD · Z X C V</span>
            }
          }
          <button (click)="session.stop()">Devolver controle</button>
        }
      }
    </div>
    @if (session.phase() === 'playing' && !session.windowControl()) {
      <div class="pads">
        @for (group of groups; track group) {
          <div class="pad">
            @for (key of group; track key) {
              <button type="button" class="key" [class.pressed]="pressed(key)"
                [attr.aria-label]="labels[key]"
                (pointerdown)="press($event, key)"
                (lostpointercapture)="release($event)"
                (pointerup)="release($event)"
                (pointercancel)="release($event)"
                (contextmenu)="$event.preventDefault()">{{ captions[key] }}</button>
            }
          </div>
        }
      </div>
    }
  `,
})
export class GamePadComponent implements OnDestroy {
  readonly game = input.required<GameSession>();
  readonly videoAvailable = input.required<boolean>();
  readonly mouseError = input('');
  readonly captureMouse = output<void>();
  readonly sendEscape = output<void>();
  readonly groups = [[0, 1, 2, 3], [7, 6, 4, 5]];
  readonly captions = ['↑', '←', '↓', '→', 'Z', 'X', 'C', 'V'];
  readonly labels = ['Cima', 'Esquerda', 'Baixo', 'Direita', 'Z', 'X', 'C', 'V'];
  private readonly keyboard = new Map<string, number>();
  private readonly touches = new Map<number, number>();
  private physical = 0;

  constructor() {
    effect((cleanup) => {
      const session = this.game();
      if (session.phase() !== 'playing' || session.paused()) return;
      const poll = () => {
        const pad = document.hasFocus() && this.videoAvailable()
          ? Array.from(navigator.getGamepads?.() ?? []).find(p => p?.mapping === 'standard')
          : undefined;
        let mask = 0;
        if (pad) {
          padButtons.forEach((button, index) => {
            if (pad.buttons[button]?.pressed) mask |= 1 << index;
          });
          if (pad.axes[1] < -0.5) mask |= 1;
          if (pad.axes[0] < -0.5) mask |= 2;
          if (pad.axes[1] > 0.5) mask |= 4;
          if (pad.axes[0] > 0.5) mask |= 8;
        }
        if (this.physical !== mask) {
          this.physical = mask;
          this.update();
        }
        frame = requestAnimationFrame(poll);
      };
      let frame = requestAnimationFrame(poll);
      cleanup(() => {
        cancelAnimationFrame(frame);
        this.physical = 0;
        this.keyboard.clear();
        this.touches.clear();
      });
    });
  }

  pressed(key: number): boolean {
    return !!(this.game().buttons() & (1 << key));
  }

  press(event: PointerEvent, key: number): void {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.touches.set(event.pointerId, key);
    this.update();
  }

  release(event: PointerEvent): void {
    if (this.touches.delete(event.pointerId)) this.update();
  }

  @HostListener('window:keydown', ['$event'])
  keyDown(event: KeyboardEvent): void {
    if (this.game().phase() !== 'playing') return;
    if (event.code === 'Escape' && !this.game().windowControl()) {
      this.game().stop();
      return;
    }
    if (this.game().windowControl() || !this.videoAvailable()) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement) return;
    const key = Math.max(keys.indexOf(event.code), aliases.indexOf(event.code));
    if (key < 0) return;
    event.preventDefault();
    if (event.repeat) return;
    this.keyboard.set(event.code, key);
    this.update();
  }

  @HostListener('window:keyup', ['$event'])
  keyUp(event: KeyboardEvent): void {
    if (this.keyboard.delete(event.code)) this.update();
  }

  private update(): void {
    let mask = this.physical;
    for (const key of this.keyboard.values()) mask |= 1 << key;
    for (const key of this.touches.values()) mask |= 1 << key;
    this.game().setButtons(mask);
  }

  @HostListener('window:blur')
  onBlur(): void {
    this.keyboard.clear();
    this.touches.clear();
    this.physical = 0;
    this.game().setButtons(0);
  }

  ngOnDestroy(): void {
    this.game().stop();
  }
}
