import { Component, EventEmitter, Input, Output } from '@angular/core';
import { NgFor } from '@angular/common';
import { ComboboxComponent } from '../combobox/combobox';
import { TranslatePipe } from '../../core/translate.pipe';

/** Etiquetas como chips: se eligen de las existentes o se crean con el combobox. */
@Component({
  selector: 'kp-tag-input',
  standalone: true,
  imports: [NgFor, ComboboxComponent, TranslatePipe],
  template: `
    <div class="tags">
      <span class="tag" *ngFor="let t of value">
        {{ t }}
        <button type="button" (click)="remove(t)" [attr.aria-label]="('tags.remove' | t) + ' ' + t">×</button>
      </span>
    </div>
    <kp-combobox
      [options]="available"
      [clearOnSelect]="true"
      [placeholder]="placeholder || ('tags.placeholder' | t)"
      [ariaLabel]="ariaLabel || ('tags.label' | t)"
      createLabelKey="tags.create"
      (picked)="add($event)"
    ></kp-combobox>
  `,
  styles: [`
    @use '../../shared/kp-ui';
    :host { display: flex; flex-direction: column; gap: 6px; }
    .tags { display: flex; flex-wrap: wrap; gap: 4px; }
    .tags:empty { display: none; }
    .tag button { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0 0 0 2px; font-size: 13px; line-height: 1; }
  `]
})
export class TagInputComponent {
  @Input() value: string[] = [];
  @Input() suggestions: string[] = [];
  @Input() placeholder = '';
  @Input() ariaLabel = '';
  @Output() valueChange = new EventEmitter<string[]>();

  get available(): string[] {
    const have = new Set(this.value.map(v => v.toLocaleLowerCase()));
    return this.suggestions.filter(s => !have.has(s.toLocaleLowerCase()));
  }

  add(tag: string): void {
    const t = (tag || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!t) return;
    if (this.value.some(v => v.toLocaleLowerCase() === t.toLocaleLowerCase())) return;
    if (this.value.length >= 20) return;
    this.value = [...this.value, t];
    this.valueChange.emit(this.value);
  }

  remove(tag: string): void {
    this.value = this.value.filter(v => v !== tag);
    this.valueChange.emit(this.value);
  }
}
