import { installFakeKeyping, uninstallFakeKeyping, testProviders, fakeEntry } from '../../../testing/fake-keyping';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PasswordsComponent } from './passwords';

describe('PasswordsComponent', () => {
  beforeEach(() => installFakeKeyping());
  afterEach(() => uninstallFakeKeyping());

  let component: PasswordsComponent;
  let fixture: ComponentFixture<PasswordsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PasswordsComponent],
      providers: testProviders
    })
    .compileComponents();

    fixture = TestBed.createComponent(PasswordsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('PasswordsComponent – flujo de emergencia', () => {
  let api: Record<string, jasmine.Spy>;
  let component: PasswordsComponent;

  beforeEach(async () => {
    api = installFakeKeyping([
      fakeEntry({ id: 'gh', label: 'Código', loginUrl: 'https://github.com/login', passwordChangeUrl: 'https://github.com/settings/security', username: 'ana-dev' }),
      fakeEntry({ id: 'bank', label: 'Banco', loginUrl: 'https://www.mibanco.es/acceso', email: 'ana@example.com' }),
      fakeEntry({ id: 'mail', label: 'Correo personal', loginUrl: 'https://accounts.google.com/signin', passwordChangeUrl: 'https://myaccount.google.com/signinoptions/password' })
    ]);
    await TestBed.configureTestingModule({ imports: [PasswordsComponent], providers: testProviders }).compileComponents();
    const fixture = TestBed.createComponent(PasswordsComponent);
    component = fixture.componentInstance;
    await component.loadEntries();
  });
  afterEach(() => uninstallFakeKeyping());

  const ids = () => component.filteredEntries.map(e => e.id).sort();

  it('busca por dominio de cualquiera de los dos enlaces', () => {
    component.searchTerm = 'github.com';
    expect(ids()).toEqual(['gh']);
    component.searchTerm = 'mibanco';
    expect(ids()).toEqual(['bank']);
    component.searchTerm = 'myaccount.google';
    expect(ids()).toEqual(['mail']);
  });

  it('ignora tildes y mayúsculas y admite varias palabras', () => {
    component.searchTerm = 'CODIGO';
    expect(ids()).toEqual(['gh']);
    component.searchTerm = 'correo personal';
    expect(ids()).toEqual(['mail']);
  });

  it('encuentra por usuario, email y servicio detectado', () => {
    component.searchTerm = 'ana-dev';
    expect(ids()).toEqual(['gh']);
    component.searchTerm = 'ana@example';
    expect(ids()).toEqual(['bank']);
    component.searchTerm = 'github';
    expect(ids()).toEqual(['gh']);
  });

  it('Enter en el buscador abre el primer resultado', async () => {
    component.searchTerm = 'banco';
    const ev = new KeyboardEvent('keydown', { key: 'Enter' });
    component.onSearchKeydown(ev);
    await Promise.resolve();
    expect(component.selected?.id).toBe('bank');
  });

  it('el acceso directo abre el enlace de cambio sin seleccionar la entrada', async () => {
    const entry = component.entries.find(e => e.id === 'gh')!;
    const ev = new MouseEvent('click');
    await component.openChangeUrl(entry, ev);
    expect(api['openExternal']).toHaveBeenCalledWith('https://github.com/settings/security');
    expect(component.selected?.id).not.toBe('gh');
  });

  it('filtra las entradas sin enlace para cambiar la contraseña', () => {
    component.onlyNoChangeUrl = true;
    expect(ids()).toEqual(['bank']);
  });

  it('al editar no guarda enlaces peligrosos', async () => {
    await component.onSelect(component.entries.find(e => e.id === 'bank')!);
    await component.startDetailEdit();
    component.editModel!.secret = 'Nueva-Secreta-123';
    component.editModel!.loginUrl = 'javascript:alert(1)';
    await component.saveDetailEdit();
    expect(component.detailError).toBeTruthy();
    expect(api['updatePassword']).not.toHaveBeenCalled();
    expect(api['updateEntry']).not.toHaveBeenCalled();
  });

  it('muestra un error en vez de la demo si la bóveda no se puede leer', async () => {
    api['listPasswords'].and.rejectWith(new Error('Vault unreadable (decrypt-failed)'));
    await component.loadEntries();
    expect(component.loadError).toBeTrue();
    expect(component.showDemo).toBeFalse();
  });
});

describe('PasswordsComponent – bóveda 2.0', () => {
  let api: Record<string, jasmine.Spy>;
  let component: PasswordsComponent;

  beforeEach(async () => {
    localStorage.removeItem('keyping.recent.v1');
    api = installFakeKeyping([
      fakeEntry({ id: 'oa', label: 'Proveedor IA', kind: 'apiKey', folder: 'Proyecto/API', envName: 'IA_API_KEY', tags: ['produccion'],
        customFields: [{ id: 'f1', name: 'Uso de la API', type: 'url', value: 'https://uso.ejemplo.test' }, { id: 'f2', name: 'Secreto', type: 'hidden', length: 12 }] }),
      fakeEntry({ id: 'cl', label: 'Panel cliente', folder: 'Proyecto/Clientes/Tienda Norte', pinned: true }),
      fakeEntry({ id: 'nt', label: 'Códigos de recuperación', kind: 'note', folder: 'Personal' }),
      fakeEntry({ id: 'zz', label: 'Zeta', folder: 'Proyecto' })
    ], { listFolders: jasmine.createSpy('listFolders').and.resolveTo(['Proyecto/Vacía']) });
    await TestBed.configureTestingModule({ imports: [PasswordsComponent], providers: testProviders }).compileComponents();
    component = TestBed.createComponent(PasswordsComponent).componentInstance;
    await component.loadEntries();
  });
  afterEach(() => uninstallFakeKeyping());

  const ids = () => component.listEntries.map(e => e.id);

  it('una carpeta muestra también sus subcarpetas, o solo lo suyo si se desmarca', () => {
    component.setView({ type: 'folder', path: 'Proyecto' });
    expect(ids().sort()).toEqual(['cl', 'oa', 'zz']);
    component.includeSubfolders = false;
    expect(ids()).toEqual(['zz']);
  });

  it('el árbol incluye las carpetas vacías y los niveles intermedios', () => {
    component.expanded = new Set(['Proyecto', 'Proyecto/Clientes']);
    const paths = component.tree.map(n => n.path);
    expect(paths).toContain('Proyecto/Vacía');
    expect(paths).toContain('Proyecto/Clientes');
    expect(paths).toContain('Proyecto/Clientes/Tienda Norte');
    expect(component.tree.find(n => n.path === 'Proyecto')!.count).toBe(3);
  });

  it('busca por etiqueta, ruta, variable y campos visibles, pero no por el valor de los ocultos', () => {
    component.searchTerm = 'produccion';
    expect(ids()).toEqual(['oa']);
    component.searchTerm = 'tienda norte';
    expect(ids()).toEqual(['cl']);
    component.searchTerm = 'IA_API_KEY';
    expect(ids()).toEqual(['oa']);
    component.searchTerm = 'uso.ejemplo';
    expect(ids()).toEqual(['oa']);
    component.searchTerm = 'valor-ficticio';
    expect(ids()).toEqual([]);
  });

  it('los fijados van primero y el filtro de tipo funciona', () => {
    expect(ids()[0]).toBe('cl');
    component.setKindFilter('apiKey');
    expect(ids()).toEqual(['oa']);
    expect(component.kindCounts.note).toBe(1);
  });

  it('los campos ocultos se piden uno a uno al mostrarlos', async () => {
    const e = component.entries.find(x => x.id === 'oa')!;
    await component.toggleField(e, e.customFields![1]);
    expect(api['getFieldValue']).toHaveBeenCalledWith('oa', 'f2');
    expect(component.revealedFields['oa:f2']).toBe('valor-ficticio');
  });

  it('el bloque .env pide la contraseña maestra y no la guarda tras usarla', async () => {
    api['previewEnv'].and.resolveTo({ names: ['IA_API_KEY'], duplicates: [] });
    api['copyEnv'].and.resolveTo({ count: 1 });
    await component.openEnvDialog('Proyecto/API');
    expect(component.envDialog?.names).toEqual(['IA_API_KEY']);
    await component.runEnv('copy');
    expect(api['copyEnv']).not.toHaveBeenCalled();
    component.envDialog!.password = 'Ficticia-Maestra';
    await component.runEnv('copy');
    expect(api['copyEnv']).toHaveBeenCalledWith('Proyecto/API', 'Ficticia-Maestra');
    expect(component.envDialog?.password).toBe('');
    expect(component.envDialog?.done).toBeTruthy();
  });

  it('avisa si la contraseña del .env es incorrecta', async () => {
    api['previewEnv'].and.resolveTo({ names: ['IA_API_KEY'], duplicates: [] });
    api['copyEnv'].and.rejectWith(new Error('env-wrong-password'));
    await component.openEnvDialog('Proyecto/API');
    component.envDialog!.password = 'mala';
    await component.runEnv('copy');
    expect(component.envDialog?.error).toBeTruthy();
  });
});
