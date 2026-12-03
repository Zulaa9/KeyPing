// Detalle de una entrada y flujo de urgencia: «Cambiar contraseña» → generar → guardar, copiar y abrir la web.
import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { I18n } from '../i18n';
import { AttachmentMeta, Entry, PublicField, VaultStore, daysLeft, daysUntil, displayName, expiryState, folderLabel, hostOf, kindOf } from '../vault';
import { Confirm, Icon, Nav, Toast, avatarOf } from '../ui';
import { PasswordField } from './password-field';

const REVEAL_MS = 30_000;

@Component({
  selector: 'kp-detail',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  @if (entry(); as e) {
    <header class="appbar">
      <button class="icon-btn" (click)="nav.back()" [attr.aria-label]="i18n.t('common.back')"><kp-icon name="back"/></button>
      <h1 class="appbar-title">{{ name() }}</h1>
      <button class="icon-btn" (click)="nav.push({ name: 'edit', id: e.id })" [attr.aria-label]="i18n.t('common.edit')"><kp-icon name="edit"/></button>
    </header>
    <main class="page">
      <div class="hero">
        <span class="avatar big" [style.--h]="avatar().hue">{{ avatar().letter }}</span>
        <div>
          <h2>{{ e.pinned ? '★ ' : '' }}{{ name() }}</h2>
          <div class="tags">
            @if (kind() !== 'password') { <span class="tag kind" [attr.data-kind]="kind()">{{ i18n.t('kind.' + kind()) }}</span> }
            @if (e.folder) { <span class="tag">{{ folder(e.folder) }}</span> }
            @for (t of e.tags || []; track t) { <span class="tag">#{{ t }}</span> }
            @if (expiry(); as x) { <span class="tag kind" [attr.data-kind]="x">{{ expiryText() }}</span> }
          </div>
        </div>
      </div>

      @if (e.length) {
        <section class="card">
          <div class="card-label">{{ i18n.t('detail.secret.' + kind()) }}</div>
          @if (kind() === 'note' || kind() === 'document') {
            <div class="note-body" [class.revealed]="plain() !== null">{{ plain() ?? i18n.t('detail.noteHidden', { n: e.length }) }}</div>
          } @else {
            <div class="secret" [class.revealed]="plain() !== null">{{ plain() ?? dots() }}</div>
          }
          <div class="btn-pair">
            <button class="btn" (click)="toggleReveal()"><kp-icon [name]="plain() !== null ? 'eyeOff' : 'eye'"/>
              {{ i18n.t(plain() !== null ? 'common.hide' : 'common.show') }}</button>
            <button class="btn primary" (click)="copyPassword()"><kp-icon name="copy"/>{{ i18n.t('common.copy') }}</button>
          </div>
        </section>
      }
      @if (e.envName) {
        <button class="card line" (click)="copy(e.envName)">
          <span><span class="card-label">{{ i18n.t('detail.envName') }}</span><span class="value mono">{{ e.envName }}</span></span>
          <kp-icon name="copy"/>
        </button>
      }

      @if (e.username) {
        <button class="card line" (click)="copy(e.username)">
          <span><span class="card-label">{{ i18n.t('detail.username') }}</span><span class="value">{{ e.username }}</span></span>
          <kp-icon name="copy"/>
        </button>
      }
      @if (e.email) {
        <button class="card line" (click)="copy(e.email)">
          <span><span class="card-label">{{ i18n.t('detail.email') }}</span><span class="value">{{ e.email }}</span></span>
          <kp-icon name="copy"/>
        </button>
      }
      @if (e.loginUrl) {
        <button class="card line" (click)="openUrl(e.loginUrl)">
          <span><span class="card-label">{{ i18n.t('detail.openSite') }}</span><span class="value">{{ host(e.loginUrl) }}</span></span>
          <kp-icon name="external"/>
        </button>
      }
      @for (f of e.customFields || []; track f.id) {
        @if (f.type === 'url') {
          <button class="card line" (click)="openUrl(f.value || '')" [disabled]="!f.value">
            <span><span class="card-label">{{ f.name }}</span><span class="value">{{ host(f.value || '') }}</span></span>
            <kp-icon name="external"/>
          </button>
        } @else if (f.type === 'hidden') {
          <section class="card" [class.cred-expired]="fieldDays(f) !== null && fieldDays(f)! < 0">
            <div class="card-label">{{ f.name }}
              @if (f.role) { <span class="tag kind" data-kind="role">{{ i18n.t('cred.role.' + f.role) }}</span> }
              @if (f.environment) { <span class="tag env" [class.prod]="isProd(f.environment)">{{ f.environment }}</span> }
              @if (fieldDays(f) !== null) { <span class="tag kind" [attr.data-kind]="fieldDays(f)! < 0 ? 'expired' : fieldDays(f)! <= 30 ? 'expiring' : 'later'">{{ daysText(fieldDays(f)!) }}</span> }
            </div>
            @if (f.env) { <button class="link-btn mono small" (click)="copy(f.env)">{{ f.env }}</button> }
            <div class="secret small-secret" [class.revealed]="fieldPlain()[f.id] !== undefined">{{ fieldPlain()[f.id] ?? '•'.repeat(Math.min(16, f.length || 8)) }}</div>
            <div class="btn-pair">
              <button class="btn" (click)="toggleField(f)"><kp-icon [name]="fieldPlain()[f.id] !== undefined ? 'eyeOff' : 'eye'"/>
                {{ i18n.t(fieldPlain()[f.id] !== undefined ? 'common.hide' : 'common.show') }}</button>
              <button class="btn" (click)="copyField(f)"><kp-icon name="copy"/>{{ i18n.t('common.copy') }}</button>
            </div>
            @if (f.link) { <button class="link-btn small" (click)="openUrl(f.link)"><kp-icon name="external" [size]="16"/>{{ host(f.link) }}</button> }
            @if (f.note) { <p class="hint">{{ f.note }}</p> }
          </section>
        } @else {
          <button class="card line" (click)="copy(f.value || '')" [disabled]="!f.value">
            <span><span class="card-label">{{ f.name }}</span><span class="value">{{ f.value }}</span></span>
            <kp-icon name="copy"/>
          </button>
        }
      }

      @if (e.attachments?.length) {
        <section class="card">
          <div class="card-label">{{ i18n.t('detail.attachments') }}</div>
          @for (a of e.attachments!; track a.id) {
            <div class="version">
              <span class="att-name">{{ a.name }} <span class="muted small">· {{ size(a.size) }}</span></span>
              @if (canPreview(a)) { <button class="btn small" (click)="preview(a)">{{ i18n.t('detail.view') }}</button> }
            </div>
          }
          <p class="hint">{{ i18n.t('detail.attachmentsHint') }}</p>
        </section>
      }

      @if (e.twoFactorEnabled && (kind() === 'password' || kind() === 'service')) { <p class="badge"><kp-icon name="shield" [size]="18"/>{{ i18n.t('detail.twoFactor') }}</p> }

      @if (kind() === 'password' || kind() === 'apiKey' || (kind() === 'service' && e.length)) {
        <section class="urgent">
          <button class="btn danger-soft big" (click)="nav.push({ name: 'newpwd', id: e.id })">
            <kp-icon name="refresh"/>{{ i18n.t(kind() === 'apiKey' ? 'detail.newKey' : changeUrl() ? 'detail.change' : 'detail.newPassword') }}</button>
          @if (changeUrl() && kind() !== 'apiKey') { <p class="hint">{{ i18n.t('detail.changeHint') }}</p> }
        </section>
      }

      <details class="card history" (toggle)="onHistory($any($event.target).open)">
        <summary><kp-icon name="history"/>{{ i18n.t('detail.history', { n: previous().length }) }}</summary>
        @for (v of previous(); track v.id) {
          <div class="version">
            <span>{{ i18n.date(v.updatedAt || v.createdAt) }} · {{ i18n.t('detail.chars', { n: v.length }) }}</span>
            <span class="version-actions">
              <button class="btn small" (click)="restore(v)">{{ i18n.t('detail.restore') }}</button>
              <button class="icon-btn" (click)="removeVersion(v)" [attr.aria-label]="i18n.t('common.delete')"><kp-icon name="trash" [size]="20"/></button>
            </span>
          </div>
        } @empty {
          <p class="muted">{{ i18n.t('detail.historyEmpty') }}</p>
        }
      </details>

      <p class="meta muted">
        {{ i18n.t('detail.updated', { d: i18n.date(e.updatedAt || e.createdAt) }) }}
      </p>
      <button class="btn" (click)="togglePin(e)">{{ i18n.t(e.pinned ? 'detail.unpin' : 'detail.pin') }}</button>
      <button class="btn ghost-danger" (click)="remove()"><kp-icon name="trash"/>{{ i18n.t('common.delete') }}</button>
    </main>
    @if (previewData(); as p) {
      <div class="sheet-backdrop" (click)="previewData.set(null)">
        <div class="sheet preview" (click)="$event.stopPropagation()" role="dialog" [attr.aria-label]="p.name">
          <div class="sheet-head"><strong>{{ p.name }}</strong>
            <button class="icon-btn" (click)="previewData.set(null)" [attr.aria-label]="i18n.t('common.close')"><kp-icon name="back"/></button></div>
          @if (p.kind === 'image') { <img [src]="p.dataUrl" [alt]="p.name"> } @else { <pre class="note-body revealed">{{ p.text }}</pre> }
        </div>
      </div>
    }
  }`
})
export class DetailScreen implements OnDestroy {
  readonly i18n = inject(I18n);
  readonly nav = inject(Nav);
  private readonly store = inject(VaultStore);
  private readonly toast = inject(Toast);
  private readonly confirm = inject(Confirm);

  readonly id = input.required<string>();
  readonly entry = computed(() => this.store.byId(this.id()));
  readonly name = computed(() => (this.entry() ? displayName(this.entry()!) : '') || this.i18n.t('list.noName'));
  readonly avatar = computed(() => avatarOf(this.name()));
  readonly dots = computed(() => '•'.repeat(Math.min(16, this.entry()?.length || 12)));
  readonly changeUrl = computed(() => this.entry()?.passwordChangeUrl || this.entry()?.loginUrl || '');
  readonly plain = signal<string | null>(null);
  readonly previous = signal<Entry[]>([]);
  readonly kind = computed(() => kindOf(this.entry()));
  readonly expiry = computed(() => (this.entry() ? expiryState(this.entry()!) : null));
  readonly expiryText = computed(() => {
    const d = this.entry() ? daysLeft(this.entry()!) : null;
    return d === null ? '' : this.daysText(d);
  });

  daysText(d: number): string {
    return d < 0 ? this.i18n.t('expiry.expiredAgo', { n: -d }) : d === 0 ? this.i18n.t('expiry.today') : this.i18n.t('expiry.inDays', { n: d });
  }

  fieldDays(f: PublicField): number | null {
    return daysUntil(f.expiresAt);
  }

  isProd(env: string): boolean {
    return /^(prod|producci[oó]n|production|live)$/i.test(env);
  }
  /** Valores de campos ocultos a la vista (se borran a los 30 s, al bloquear y al salir). */
  readonly fieldPlain = signal<Record<string, string | undefined>>({});
  readonly previewData = signal<({ name: string } & ({ kind: 'image'; dataUrl: string } | { kind: 'text'; text: string })) | null>(null);
  readonly Math = Math;
  private hideTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // Si la entrada cambia (nueva versión, otra entrada) se oculta la contraseña mostrada.
    effect(() => {
      this.id();
      untracked(() => {
        this.hide();
        void this.loadHistory();
      });
    });
    this.store.onLock(() => this.hide());
  }

  ngOnDestroy(): void {
    this.hide();
  }

  host(url: string): string {
    return hostOf(url) || url;
  }

  async toggleReveal(): Promise<void> {
    if (this.plain() !== null) return this.hide();
    const pwd = await this.store.svc.getPassword(this.id());
    if (typeof pwd !== 'string') return;
    this.plain.set(pwd);
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), REVEAL_MS);
  }

  hide(): void {
    clearTimeout(this.hideTimer);
    this.plain.set(null);
    this.fieldPlain.set({});
    this.previewData.set(null);
  }

  folder(path: string): string {
    return folderLabel(path);
  }

  async toggleField(f: PublicField): Promise<void> {
    const cur = { ...this.fieldPlain() };
    if (cur[f.id] !== undefined) {
      delete cur[f.id];
      this.fieldPlain.set(cur);
      return;
    }
    const v = await this.store.svc.getFieldValue(this.id(), f.id);
    if (typeof v !== 'string') return;
    this.fieldPlain.set({ ...cur, [f.id]: v });
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), REVEAL_MS);
  }

  async copyField(f: PublicField): Promise<void> {
    const ok = await this.store.svc.copyField(this.id(), f.id);
    this.toast.show(this.i18n.t(ok ? 'copy.done' : 'copy.fail'));
  }

  canPreview(a: AttachmentMeta): boolean {
    return /^(image\/(png|jpeg|gif|webp|bmp)|text\/plain)$/.test(a.mime);
  }

  size(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  async preview(a: AttachmentMeta): Promise<void> {
    const p = (await this.store.svc.previewAttachment(this.id(), a.id)) as any;
    if (!p) return this.toast.show(this.i18n.t('common.error'));
    this.previewData.set({ name: a.name, ...p });
  }

  async togglePin(e: Entry): Promise<void> {
    await this.store.togglePin(e);
  }

  async copyPassword(): Promise<void> {
    const ok = await this.store.svc.copyPassword(this.id());
    this.toast.show(this.i18n.t(ok ? 'copy.done' : 'copy.fail'));
  }

  async copy(text: string): Promise<void> {
    const ok = await this.store.svc.copyText(text);
    this.toast.show(this.i18n.t(ok ? 'copy.done' : 'copy.fail'));
  }

  async openUrl(url: string): Promise<void> {
    if (!(await this.store.svc.openExternal(url))) this.toast.show(this.i18n.t('detail.openFailed'));
  }

  onHistory(open: boolean): void {
    if (open) void this.loadHistory();
  }

  private async loadHistory(): Promise<void> {
    const chain = (await this.store.svc.getPasswordHistory(this.id())) as Entry[];
    this.previous.set(chain.filter(v => v.active === false));
  }

  async restore(v: Entry): Promise<void> {
    const restored = (await this.store.svc.restorePasswordVersion(v.id)) as Entry;
    await this.store.refresh();
    this.toast.show(this.i18n.t('detail.restored'));
    this.nav.replace({ name: 'detail', id: restored.id });
  }

  async removeVersion(v: Entry): Promise<void> {
    if (!(await this.confirm.ask(this.i18n.t('detail.versionDeleteConfirm'), this.i18n.t('common.delete')))) return;
    await this.store.svc.deletePasswordVersion(v.id);
    await this.loadHistory();
  }

  async remove(): Promise<void> {
    if (!(await this.confirm.ask(this.i18n.t('detail.deleteConfirm', { name: this.name() }), this.i18n.t('common.delete')))) return;
    await this.store.remove(this.id());
    this.toast.show(this.i18n.t('detail.deleted'));
    this.nav.back();
  }
}

/** Contraseña nueva para una entrada existente: se guarda antes de abrir la web para no perderla nunca. */
@Component({
  selector: 'kp-newpwd',
  standalone: true,
  imports: [Icon, PasswordField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <header class="appbar">
    <button class="icon-btn" (click)="nav.back()" [attr.aria-label]="i18n.t('common.back')"><kp-icon name="back"/></button>
    <h1 class="appbar-title">{{ i18n.t(isKey() ? 'newpwd.titleKey' : 'newpwd.title') }}</h1>
    <span class="icon-btn-space"></span>
  </header>
  <main class="page">
    <p class="lead">{{ name() }}</p>
    <p class="muted">{{ i18n.t(changeUrl() ? 'newpwd.lead' : 'newpwd.leadNoUrl') }}</p>
    @if (isKey()) {
      <label class="field">
        <span>{{ i18n.t('detail.secret.apiKey') }}</span>
        <input id="key-field" class="mono" [value]="password()" (input)="password.set($any($event.target).value)"
          autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="4096">
      </label>
    } @else {
      <kp-password-field [(value)]="password" [autoGenerate]="true"/>
    }
    @if (error()) { <p class="msg error" role="alert">{{ error() }}</p> }
    <div class="actions">
      @if (changeUrl()) {
        <button class="btn primary big" (click)="save(true)" [disabled]="busy() || !password()">
          <kp-icon name="external"/>{{ i18n.t('newpwd.saveOpen') }}</button>
        <button class="btn" (click)="save(false)" [disabled]="busy() || !password()">{{ i18n.t('newpwd.saveOnly') }}</button>
      } @else {
        <button class="btn primary big" (click)="save(false)" [disabled]="busy() || !password()">
          <kp-icon name="check"/>{{ i18n.t('common.save') }}</button>
      }
    </div>
  </main>`
})
export class NewPasswordScreen {
  readonly i18n = inject(I18n);
  readonly nav = inject(Nav);
  private readonly store = inject(VaultStore);
  private readonly toast = inject(Toast);

  readonly id = input.required<string>();
  readonly entry = computed(() => this.store.byId(this.id()));
  readonly name = computed(() => (this.entry() ? displayName(this.entry()!) : '') || this.i18n.t('list.noName'));
  readonly changeUrl = computed(() => this.entry()?.passwordChangeUrl || this.entry()?.loginUrl || '');
  readonly isKey = computed(() => kindOf(this.entry()) === 'apiKey');
  readonly password = signal('');
  readonly busy = signal(false);
  readonly error = signal('');

  async save(openSite: boolean): Promise<void> {
    if (!this.password() || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    // La entrada activa cambia de id al guardar: el enlace se toma antes.
    const url = this.changeUrl();
    try {
      const updated = await this.store.replacePassword(this.id(), this.password());
      this.password.set('');
      // Copiada para pegarla en la web; el portapapeles se limpia solo a los 20 s.
      if (openSite) {
        await this.store.svc.copyPassword(updated.id);
        this.nav.backTo({ name: 'detail', id: updated.id });
        this.toast.show(this.i18n.t('newpwd.done'), 4000);
        if (url && !(await this.store.svc.openExternal(url))) this.toast.show(this.i18n.t('detail.openFailed'));
      } else {
        this.toast.show(this.i18n.t('edit.saved'));
        this.nav.backTo({ name: 'detail', id: updated.id });
      }
    } catch {
      this.error.set(this.i18n.t('common.error'));
    } finally {
      this.busy.set(false);
    }
  }
}
