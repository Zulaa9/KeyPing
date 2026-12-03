// Pestaña Contraseñas: buscador fijo, carpetas en chips y filas grandes. Tocar una fila abre el detalle.
import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { I18n } from '../i18n';
import { Entry, VaultStore, displayName, expiryState, fold, folderLabel, hostOf, kindOf } from '../vault';
import { isInFolder, parentFolder } from '../../../../core/folders';
import { Icon, Nav, Toast, avatarOf } from '../ui';

/** Búsqueda y carpeta elegidas: se mantienen al volver del detalle. */
@Injectable({ providedIn: 'root' })
export class ListState {
  readonly query = signal('');
  readonly folder = signal<string | null>(null);
  readonly sort = signal<'name' | 'recent'>(readSort());

  toggleSort(): void {
    this.sort.set(this.sort() === 'name' ? 'recent' : 'name');
    try { localStorage.setItem(SORT_KEY, this.sort()); } catch { /* sin persistencia */ }
  }
}

const SORT_KEY = 'kp-mobile-sort';
function readSort(): 'name' | 'recent' {
  try { return localStorage.getItem(SORT_KEY) === 'recent' ? 'recent' : 'name'; } catch { return 'name'; }
}

@Component({
  selector: 'kp-list',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <header class="appbar large">
    <div class="appbar-row">
      <h1>{{ i18n.t('tab.passwords') }}</h1>
      <button class="icon-btn" (click)="store.lock()" [attr.aria-label]="i18n.t('list.lock')"><kp-icon name="lock"/></button>
    </div>
    <label class="search">
      <kp-icon name="search" [size]="20"/>
      <input id="search" type="search" [value]="state.query()" (input)="state.query.set($any($event.target).value)"
        (keydown.enter)="openFirst()" [placeholder]="i18n.t('list.search')" autocomplete="off" autocapitalize="off"
        spellcheck="false" enterkeyhint="search">
    </label>
    @if (store.folders().length) {
      <!-- Carpetas por niveles: en la raíz, las de primer nivel; dentro de una, volver y sus subcarpetas. -->
      <div class="chips" role="tablist">
        @if (state.folder() === null) {
          <button class="chip on" role="tab">{{ i18n.t('list.all') }}</button>
        } @else {
          <button class="chip" (click)="state.folder.set(parent())" [attr.aria-label]="i18n.t('list.up')"><kp-icon name="back" [size]="16"/>{{ parentName() }}</button>
          <button class="chip on" role="tab">{{ leaf(state.folder()!) }}</button>
        }
        @for (f of childFolders(); track f) {
          <button class="chip" role="tab" (click)="state.folder.set(f)">{{ leaf(f) }}</button>
        }
      </div>
    }
  </header>

  @if (!store.entries().length) {
    <section class="empty">
      <div class="empty-icon"><kp-icon name="key" [size]="40"/></div>
      <h2>{{ i18n.t('list.empty.title') }}</h2>
      <p class="muted">{{ i18n.t('list.empty.lead') }}</p>
      <button class="btn primary" (click)="nav.push({ name: 'edit' })"><kp-icon name="plus"/>{{ i18n.t('list.empty.add') }}</button>
      <button class="btn" (click)="nav.push({ name: 'import' })"><kp-icon name="upload"/>{{ i18n.t('list.empty.import') }}</button>
    </section>
  } @else {
    <div class="list-head">
      <p class="count muted">{{ i18n.t('list.count', { n: store.entries().length }) }}</p>
      <button class="sort-btn" (click)="state.toggleSort()"><kp-icon name="sort" [size]="16"/>
        {{ i18n.t(state.sort() === 'name' ? 'list.sortName' : 'list.sortRecent') }}</button>
    </div>
    <ul class="rows">
      @for (e of filtered(); track e.id) {
        <li class="row-wrap">
          <button class="row" (click)="open(e)">
            <span class="avatar" [style.--h]="avatar(e).hue">{{ avatar(e).letter }}</span>
            <span class="row-text">
              <span class="row-title">
                @if (e.pinned) { <span class="pin" aria-hidden="true">★</span> }
                {{ name(e) }}
                @if (kind(e) !== 'password') { <span class="kind" [attr.data-kind]="kind(e)">{{ i18n.t('kind.' + kind(e)) }}</span> }
                @if (expiry(e); as x) { <span class="kind" [attr.data-kind]="x">{{ i18n.t('expiry.' + x) }}</span> }
              </span>
              @if (sub(e)) { <span class="row-sub">{{ sub(e) }}</span> }
            </span>
          </button>
          @if (e.length) {
            <button class="row-copy" (click)="copy(e)" [attr.aria-label]="i18n.t('list.copy', { name: name(e) })"><kp-icon name="copy"/></button>
          }
        </li>
      } @empty {
        <li class="none muted">{{ i18n.t('list.noResults', { q: state.query() }) }}</li>
      }
    </ul>
  }
  <button class="fab" (click)="nav.push({ name: 'edit' })" [attr.aria-label]="i18n.t('list.add')"><kp-icon name="plus" [size]="28"/></button>`
})
export class ListScreen {
  readonly i18n = inject(I18n);
  readonly store = inject(VaultStore);
  readonly nav = inject(Nav);
  readonly state = inject(ListState);
  private readonly toast = inject(Toast);

  /** Subcarpetas directas de la carpeta actual (o las de primer nivel en la raíz). */
  readonly childFolders = computed(() => {
    const cur = this.state.folder();
    const depth = cur ? cur.split('/').length + 1 : 1;
    return this.store.folders().filter(f => f.split('/').length === depth && (!cur || isInFolder(f, cur)));
  });
  readonly parent = computed(() => {
    const p = parentFolder(this.state.folder() || '');
    return p || null;
  });
  readonly parentName = computed(() => (this.parent() ? this.leaf(this.parent()!) : this.i18n.t('list.all')));

  readonly filtered = computed(() => {
    const q = fold(this.state.query().trim());
    // Con búsqueda se busca en toda la bóveda; si no, en la carpeta elegida y sus subcarpetas.
    const folder = q ? null : this.state.folder();
    const words = q.split(/\s+/).filter(Boolean);
    const list = this.store.entries().filter(e => {
      if (folder !== null && !isInFolder(e.folder || '', folder)) return false;
      if (!words.length) return true;
      const hay = this.haystack(e);
      return words.every(w => hay.includes(w));
    });
    const pinnedFirst = (a: Entry, b: Entry) => (a.pinned === b.pinned ? 0 : a.pinned ? -1 : 1);
    if (this.state.sort() === 'recent') return [...list].sort((a, b) => pinnedFirst(a, b) || (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    return [...list].sort(pinnedFirst);
  });

  /** Texto en el que se busca: nombre, cuenta, webs, ruta, etiquetas, variable y campos visibles. */
  private haystack(e: Entry): string {
    return fold([
      e.label, e.username, e.email, folderLabel(e.folder), e.folder, hostOf(e.loginUrl), hostOf(e.passwordChangeUrl), e.envName,
      e.environment, ...(e.tags || []), ...(e.projects || []),
      ...(e.customFields || []).flatMap(f => [f.name, f.env, f.environment, f.note, f.type === 'hidden' ? '' : f.value]),
      ...(e.attachments || []).map(a => a.name)
    ].filter(Boolean).join(' '));
  }

  leaf(path: string): string {
    const segs = path.split('/');
    return segs[segs.length - 1];
  }

  kind(e: Entry) {
    return kindOf(e);
  }

  expiry(e: Entry) {
    return expiryState(e);
  }

  name(e: Entry): string {
    return displayName(e) || this.i18n.t('list.noName');
  }

  sub(e: Entry): string {
    const parts = [e.envName || e.username || e.email, hostOf(e.loginUrl)].filter(Boolean);
    // Fuera de su carpeta (búsqueda o vista general) se indica dónde está.
    const cur = this.state.query().trim() ? null : this.state.folder();
    if (e.folder && e.folder !== cur) parts.push(folderLabel(cur && isInFolder(e.folder, cur) ? e.folder.slice(cur.length + 1) : e.folder));
    return [...new Set(parts)].join(' · ');
  }

  avatar(e: Entry) {
    return avatarOf(this.name(e));
  }

  /** Copiar sin abrir la entrada: lo más rápido para pegar la contraseña en otra app. */
  async copy(e: Entry): Promise<void> {
    const ok = await this.store.svc.copyPassword(e.id);
    navigator.vibrate?.(20);
    this.toast.show(this.i18n.t(ok ? 'copy.done' : 'copy.fail'));
  }

  open(e: Entry): void {
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.nav.push({ name: 'detail', id: e.id });
  }

  /** Intro en el buscador abre el primer resultado: buscar y abrir sin soltar el teclado. */
  openFirst(): void {
    const first = this.filtered()[0];
    if (first) this.open(first);
  }
}
