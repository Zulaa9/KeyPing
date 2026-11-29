// Añadir o editar una entrada en una sola columna. Lo esencial arriba; el resto, plegado en «Más datos».
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18n } from '../i18n';
import { EntryKind, EntryMeta, VaultStore, cleanUrl, kindOf } from '../vault';
import { Icon, Nav, Toast } from '../ui';
import { PasswordField } from './password-field';

@Component({
  selector: 'kp-edit',
  standalone: true,
  imports: [FormsModule, Icon, PasswordField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <header class="appbar">
    <button class="icon-btn" (click)="nav.back()" [attr.aria-label]="i18n.t('common.back')"><kp-icon name="back"/></button>
    <h1 class="appbar-title">{{ i18n.t(isNew() ? (kind() === 'password' ? 'edit.newTitle' : 'edit.newTitle.' + kind()) : 'edit.editTitle') }}</h1>
    <button class="text-btn" (click)="save()" [disabled]="busy()">{{ i18n.t('common.save') }}</button>
  </header>
  <form class="page stack" (ngSubmit)="save()">
    @if (isNew() && !initialPassword()) {
      <div class="segmented wide three" role="radiogroup" [attr.aria-label]="i18n.t('edit.kind')">
        @for (k of kinds; track k) {
          <button type="button" role="radio" [class.on]="kind() === k" [attr.aria-checked]="kind() === k" (click)="setKind(k)">{{ i18n.t('kind.' + k) }}</button>
        }
      </div>
    }
    <label class="field">
      <span>{{ i18n.t('edit.label') }}</span>
      <input id="edit-label" name="label" [(ngModel)]="m.label" [placeholder]="i18n.t(kind() === 'password' ? 'edit.labelPh' : 'edit.labelPh.' + kind())" maxlength="512" enterkeyhint="next">
    </label>
    @if (kind() === 'note') {
      <label class="field">
        <span>{{ i18n.t('detail.secret.note') }}</span>
        <textarea id="edit-note" name="note" rows="8" [ngModel]="noteText()" (ngModelChange)="noteText.set($event)" maxlength="65536" autocapitalize="sentences"></textarea>
      </label>
    } @else if (kind() === 'apiKey') {
      @if (isNew()) {
        <label class="field">
          <span>{{ i18n.t('detail.secret.apiKey') }}</span>
          <input id="edit-key" name="key" class="mono" [ngModel]="password()" (ngModelChange)="password.set($event)" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="4096">
        </label>
      }
      <label class="field">
        <span>{{ i18n.t('detail.envName') }}</span>
        <input id="edit-env" name="envName" class="mono" [(ngModel)]="m.envName" [placeholder]="'OPENAI_API_KEY'" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="128">
      </label>
    } @else {
      <label class="field">
        <span>{{ i18n.t('edit.username') }}</span>
        <input id="edit-username" name="username" [(ngModel)]="m.username" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="512">
      </label>
      @if (isNew()) {
        <kp-password-field [(value)]="password" [autoGenerate]="!initialPassword()"/>
      }
      <label class="field">
        <span>{{ i18n.t('edit.changeUrl') }}</span>
        <input id="edit-change-url" name="changeUrl" type="url" inputmode="url" [(ngModel)]="m.passwordChangeUrl" [placeholder]="i18n.t('edit.urlPh')"
          autocapitalize="off" spellcheck="false">
      </label>
    }
    <details class="more" [open]="!isNew()">
      <summary>{{ i18n.t('edit.more') }}</summary>
      @if (kind() !== 'note') {
      <label class="field">
        <span>{{ i18n.t('edit.email') }}</span>
        <input id="edit-email" name="email" type="email" inputmode="email" [(ngModel)]="m.email" autocomplete="off" maxlength="512">
      </label>
      <label class="field">
        <span>{{ i18n.t(kind() === 'apiKey' ? 'edit.consoleUrl' : 'edit.loginUrl') }}</span>
        <input id="edit-login-url" name="loginUrl" type="url" inputmode="url" [(ngModel)]="m.loginUrl" [placeholder]="i18n.t('edit.urlPh')"
          autocapitalize="off" spellcheck="false">
      </label>
      @if (kind() === 'apiKey') {
        <label class="field">
          <span>{{ i18n.t('edit.rotateUrl') }}</span>
          <input id="edit-rotate-url" name="changeUrl" type="url" inputmode="url" [(ngModel)]="m.passwordChangeUrl" [placeholder]="i18n.t('edit.urlPh')"
            autocapitalize="off" spellcheck="false">
        </label>
      }
      }
      <label class="field">
        <span>{{ i18n.t('edit.folder') }}</span>
        <input id="edit-folder" name="folder" [(ngModel)]="m.folder" list="kp-folders" maxlength="1024" autocapitalize="off">
        <datalist id="kp-folders">@for (f of store.folders(); track f) { <option [value]="f"></option> }</datalist>
        <span class="hint">{{ i18n.t('edit.folderHint') }}</span>
      </label>
      @if (kind() === 'password') {
        <label class="toggle row-toggle">
          <input id="edit-2fa" type="checkbox" name="twoFactor" [(ngModel)]="m.twoFactorEnabled">{{ i18n.t('edit.twoFactor') }}
        </label>
      }
      @if (hasExtras()) { <p class="hint">{{ i18n.t('edit.extrasHint') }}</p> }
    </details>
    @if (error()) { <p class="msg error" role="alert">{{ error() }}</p> }
    <button class="btn primary big" type="submit" [disabled]="busy()"><kp-icon name="check"/>{{ i18n.t('common.save') }}</button>
  </form>`
})
export class EditScreen implements OnInit {
  readonly i18n = inject(I18n);
  readonly nav = inject(Nav);
  readonly store = inject(VaultStore);
  private readonly toast = inject(Toast);

  readonly id = input<string | undefined>(undefined);
  readonly initialPassword = input<string | undefined>(undefined);
  readonly isNew = computed(() => !this.id());
  readonly kinds: EntryKind[] = ['password', 'apiKey', 'note'];
  readonly kind = signal<EntryKind>('password');
  /** Campos personalizados, etiquetas o adjuntos: se editan en el ordenador y aquí se conservan. */
  readonly hasExtras = signal(false);
  readonly noteText = signal('');
  private originalNote: string | null = null;
  readonly password = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  m: EntryMeta = { label: '', username: '', email: '', loginUrl: '', passwordChangeUrl: '', folder: '', twoFactorEnabled: false, envName: '' };

  /** Al cambiar de tipo se descarta lo escrito o generado: una contraseña generada no es una API key. */
  setKind(k: EntryKind): void {
    if (this.kind() === k) return;
    this.kind.set(k);
    this.password.set('');
    this.noteText.set('');
  }

  ngOnInit(): void {
    const id = this.id();
    const e = id ? this.store.byId(id) : undefined;
    if (e) {
      this.kind.set(kindOf(e));
      this.hasExtras.set(!!(e.customFields?.length || e.tags?.length || e.attachments?.length));
      this.m = {
        label: e.label || '', username: e.username || '', email: e.email || '', loginUrl: e.loginUrl || '',
        passwordChangeUrl: e.passwordChangeUrl || '', folder: e.folder || '', twoFactorEnabled: !!e.twoFactorEnabled,
        envName: e.envName || ''
      };
      // Una nota se edita sobre su texto actual.
      if (this.kind() === 'note') {
        void this.store.svc.getPassword(e.id).then(t => {
          this.originalNote = typeof t === 'string' ? t : '';
          this.noteText.set(this.originalNote);
        });
      }
    }
    if (this.initialPassword()) this.password.set(this.initialPassword()!);
  }

  async save(): Promise<void> {
    if (this.busy()) return;
    const kind = this.kind();
    const label = this.m.label.trim();
    if (!label && (kind !== 'password' || (!this.m.username.trim() && !this.m.email.trim()))) return this.error.set(this.i18n.t('edit.needLabel'));
    const secret = kind === 'note' ? this.noteText() : this.password();
    if (this.isNew() && !secret) return this.error.set(this.i18n.t(kind === 'note' ? 'edit.needNote' : kind === 'apiKey' ? 'edit.needKey' : 'edit.needPassword'));
    const login = cleanUrl(this.m.loginUrl);
    const change = cleanUrl(this.m.passwordChangeUrl);
    if (!login.ok || !change.ok) return this.error.set(this.i18n.t('edit.invalidUrl'));
    const envName = (this.m.envName || '').trim();
    if (kind === 'apiKey' && envName && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(envName)) return this.error.set(this.i18n.t('edit.invalidEnv'));
    const meta: EntryMeta = {
      ...this.m, kind, label, username: this.m.username.trim(), email: this.m.email.trim(), folder: this.m.folder.trim(),
      loginUrl: login.value, passwordChangeUrl: change.value, envName
    };
    this.busy.set(true);
    this.error.set('');
    try {
      let saved;
      if (this.isNew()) {
        saved = await this.store.add(secret, meta);
      } else {
        let id = this.id()!;
        // Texto de la nota cambiado: versión nueva (la anterior queda en el historial).
        if (kind === 'note' && this.originalNote !== null && this.noteText() !== this.originalNote) {
          if (!this.noteText()) return this.error.set(this.i18n.t('edit.needNote'));
          id = (await this.store.replacePassword(id, this.noteText())).id;
        }
        saved = await this.store.updateMeta(id, meta);
      }
      this.password.set('');
      this.noteText.set('');
      this.toast.show(this.i18n.t('edit.saved'));
      if (this.isNew()) this.nav.replace({ name: 'detail', id: saved.id });
      else this.nav.backTo({ name: 'detail', id: saved.id });
    } catch {
      this.error.set(this.i18n.t('common.error'));
    } finally {
      this.busy.set(false);
    }
  }
}
