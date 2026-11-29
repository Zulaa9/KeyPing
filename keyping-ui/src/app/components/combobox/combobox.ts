import { Component, ElementRef, EventEmitter, HostListener, Input, Output, ViewChild } from '@angular/core';
import { NgFor, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '../../core/translate.pipe';

export type ComboOption = { value: string; label: string; depth?: number; hint?: string };

/** Minúsculas y sin tildes, para buscar «nandu» y encontrar «Ñandú». */
export function foldText(s: string | undefined | null): string {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}

/**
 * Combobox con búsqueda y creación: se escribe para filtrar, se elige con flechas/Enter o ratón y,
 * si el texto no existe, ofrece «Crear …». Se usa para carpetas, usuarios, correos, etiquetas y
 * nombres de campo.
 */
@Component({
  selector: 'kp-combobox',
  standalone: true,
  imports: [NgFor, NgIf, FormsModule, TranslatePipe],
  templateUrl: './combobox.html',
  styleUrls: ['./combobox.scss']
})
export class ComboboxComponent {
  private static seq = 0;
  readonly listId = `kp-combo-${++ComboboxComponent.seq}`;

  @Input() options: (string | ComboOption)[] = [];
  @Input() placeholder = '';
  @Input() allowCreate = true;
  /** Vacía el campo tras elegir (modo «añadir», p. ej. etiquetas). */
  @Input() clearOnSelect = false;
  @Input() ariaLabel = '';
  @Input() createLabelKey = 'combo.create';
  @Input() noneLabel?: string;
  @Input() inputId?: string;
  @Input() invalid = false;
  @Input() maxResults = 60;

  @Input() set value(v: string | null | undefined) {
    this._value = v || '';
    if (!this.open) this.text = this.labelFor(this._value);
  }
  get value(): string {
    return this._value;
  }
  @Output() valueChange = new EventEmitter<string>();
  @Output() picked = new EventEmitter<string>();

  @ViewChild('input', { static: true }) input!: ElementRef<HTMLInputElement>;

  text = '';
  open = false;
  active = 0;
  private _value = '';
  private typed = false;

  constructor(private host: ElementRef<HTMLElement>) {}

  private get normalized(): ComboOption[] {
    return this.options.map(o => (typeof o === 'string' ? { value: o, label: o } : o));
  }

  labelFor(value: string): string {
    if (!value) return '';
    return this.normalized.find(o => o.value === value)?.label ?? value;
  }

  get filtered(): ComboOption[] {
    const all = this.normalized;
    const term = this.typed ? foldText(this.text) : '';
    if (!term) return all.slice(0, this.maxResults);
    const words = term.split(/\s+/);
    return all
      .filter(o => {
        const hay = foldText(`${o.label} ${o.value} ${o.hint || ''}`);
        return words.every(w => hay.includes(w));
      })
      .slice(0, this.maxResults);
  }

  get canCreate(): boolean {
    const t = this.text.trim();
    if (!this.allowCreate || !this.typed || !t) return false;
    const f = foldText(t);
    return !this.normalized.some(o => foldText(o.value) === f || foldText(o.label) === f);
  }

  /** Número total de filas navegables: opciones + «Crear». */
  get rowCount(): number {
    return this.filtered.length + (this.canCreate ? 1 : 0) + (this.noneLabel ? 1 : 0);
  }

  onFocus(): void {
    this.openList();
    queueMicrotask(() => this.input.nativeElement.select());
  }

  openList(): void {
    this.open = true;
    this.typed = false;
    this.active = 0;
  }

  onInput(): void {
    this.open = true;
    this.typed = true;
    this.active = 0;
  }

  onKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (!this.open) this.openList();
      else this.active = Math.min(this.rowCount - 1, this.active + 1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      this.active = Math.max(0, this.active - 1);
    } else if (ev.key === 'Enter') {
      if (!this.open) return;
      ev.preventDefault();
      this.chooseIndex(this.active);
    } else if (ev.key === 'Escape') {
      if (this.open) {
        ev.stopPropagation();
        this.close(true);
      }
    } else if (ev.key === 'Tab') {
      this.close(false);
    }
  }

  /** Índices: [ninguna?] [opciones...] [crear?] */
  chooseIndex(i: number): void {
    let idx = i;
    if (this.noneLabel) {
      if (idx === 0) return this.commit('');
      idx--;
    }
    const opts = this.filtered;
    if (idx < opts.length) return this.commit(opts[idx].value);
    if (this.canCreate) return this.commit(this.text.trim());
    // Sin opciones ni creación: Enter conserva lo escrito si se permite crear.
    this.close(true);
  }

  commit(value: string): void {
    this._value = value;
    this.valueChange.emit(value);
    this.picked.emit(value);
    this.open = false;
    this.typed = false;
    this.text = this.clearOnSelect ? '' : this.labelFor(value);
  }

  close(revert: boolean): void {
    if (!this.open) return;
    this.open = false;
    if (revert || !this.allowCreate) {
      this.text = this.clearOnSelect ? '' : this.labelFor(this._value);
    } else if (this.typed && this.text.trim() !== this.labelFor(this._value)) {
      // Al salir del campo con texto nuevo se acepta como valor (como un campo de texto normal).
      if (this.clearOnSelect) this.text = '';
      else this.commit(this.text.trim());
    }
    this.typed = false;
  }

  clear(ev: Event): void {
    ev.stopPropagation();
    this.commit('');
    this.input.nativeElement.focus();
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(ev: MouseEvent): void {
    if (!this.open) return;
    if (!this.host.nativeElement.contains(ev.target as Node)) this.close(false);
  }

  trackOpt(_i: number, o: ComboOption): string {
    return o.value;
  }
}
