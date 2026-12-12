import { ChangeDetectionStrategy, Component, Input, OnDestroy } from '@angular/core';
import { TranslatePipe } from '../../core/translate.pipe';

/**
 * Botón de ojo para ver u ocultar lo que se escribe en un campo de contraseña. Se coloca dentro de un
 * contenedor `.kp-reveal` junto al input y cambia su `type`. No guarda el valor ni lo copia: solo lo muestra.
 */
@Component({
  selector: 'kp-reveal',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Default,
  template: `
    <button
      type="button"
      class="kp-eye"
      [disabled]="disabled"
      [attr.aria-pressed]="shown"
      [attr.aria-label]="(shown ? 'reveal.hide' : 'reveal.show') | t"
      [attr.title]="(shown ? 'reveal.hide' : 'reveal.show') | t"
      (mousedown)="$event.preventDefault()"
      (click)="toggle()"
    >
      @if (shown) {
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7a12.6 12.6 0 0 1-3.2 4.3M6.1 6.1A12.8 12.8 0 0 0 2 12c1 2.5 5 7 10 7a9.7 9.7 0 0 0 4.2-.9"
            fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      } @else {
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
          <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8" />
        </svg>
      }
    </button>
  `
})
export class RevealToggleComponent implements OnDestroy {
  /** El input al que afecta (referencia de plantilla: `#campo` y `[for]="campo"`). */
  @Input({ required: true }) for!: HTMLInputElement;
  @Input() disabled = false;

  shown = false;

  toggle(): void {
    this.shown = !this.shown;
    if (this.for) this.for.type = this.shown ? 'text' : 'password';
  }

  ngOnDestroy(): void {
    if (this.for) this.for.type = 'password';
  }
}
