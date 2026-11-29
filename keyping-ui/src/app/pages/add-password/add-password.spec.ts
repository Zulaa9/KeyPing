import { installFakeKeyping, uninstallFakeKeyping, testProviders } from '../../../testing/fake-keyping';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AddPasswordComponent } from './add-password';

describe('AddPasswordComponent', () => {
  beforeEach(() => installFakeKeyping());
  afterEach(() => uninstallFakeKeyping());

  let component: AddPasswordComponent;
  let fixture: ComponentFixture<AddPasswordComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddPasswordComponent],
      providers: testProviders
    })
    .compileComponents();

    fixture = TestBed.createComponent(AddPasswordComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('AddPasswordComponent – validación', () => {
  let api: Record<string, jasmine.Spy>;
  let component: AddPasswordComponent;

  beforeEach(async () => {
    api = installFakeKeyping();
    await TestBed.configureTestingModule({ imports: [AddPasswordComponent], providers: testProviders }).compileComponents();
    component = TestBed.createComponent(AddPasswordComponent).componentInstance;
  });
  afterEach(() => uninstallFakeKeyping());

  it('no guarda si un enlace usa un esquema peligroso', async () => {
    component.model.secret = 'Secret-123456';
    component.model.passwordChangeUrl = 'javascript:alert(1)';
    await component.onSave();
    expect(component.saveError).toBeTruthy();
    expect(api['createEntry']).not.toHaveBeenCalled();
  });

  it('evita guardados dobles si se pulsa dos veces', async () => {
    component.model.secret = 'Secret-123456';
    component.model.passwordChangeUrl = 'github.com/settings/security';
    await Promise.all([component.onSave(), component.onSave()]);
    expect(api['createEntry']).toHaveBeenCalledTimes(1);
  });

  it('muestra un error si el guardado falla', async () => {
    api['createEntry'].and.rejectWith(new Error('boom'));
    component.model.secret = 'Secret-123456';
    await component.onSave();
    expect(component.saveError).toBeTruthy();
  });

  it('una API key guarda tipo, variable de entorno, carpeta anidada y campos', async () => {
    component.model.kind = 'apiKey';
    component.model.label = 'Proveedor IA';
    component.model.secret = 'sk-ficticia-123';
    component.model.envName = 'IA_API_KEY';
    component.model.folder = 'Proyecto/API';
    component.model.customFields = [{ name: 'Uso de la API', type: 'url', value: 'https://uso.ejemplo.test' }];
    await component.onSave();
    const [secret, meta] = api['createEntry'].calls.mostRecent().args;
    expect(secret).toBe('sk-ficticia-123');
    expect(meta.kind).toBe('apiKey');
    expect(meta.envName).toBe('IA_API_KEY');
    expect(meta.folder).toBe('Proyecto/API');
    expect(meta.customFields[0]).toEqual(jasmine.objectContaining({ name: 'Uso de la API', type: 'url' }));
  });

  it('rechaza una variable de entorno no válida', async () => {
    component.model.kind = 'apiKey';
    component.model.secret = 'sk-ficticia-123';
    component.model.envName = '1-MAL';
    await component.onSave();
    expect(component.saveError).toBeTruthy();
    expect(api['createEntry']).not.toHaveBeenCalled();
  });

  it('un documento necesita un adjunto o una descripción', async () => {
    component.model.kind = 'document';
    await component.onSave();
    expect(component.saveError).toBeTruthy();
    expect(api['createEntry']).not.toHaveBeenCalled();
  });

  it('los adjuntos en cola se suben después de crear el elemento', async () => {
    component.model.kind = 'document';
    component.model.label = 'Clave de recuperación';
    component.queued = [{ file: new File(['ficticio'], 'clave.txt', { type: 'text/plain' }) }];
    await component.onSave();
    expect(api['createEntry']).toHaveBeenCalled();
    expect(api['addAttachmentData']).toHaveBeenCalledWith('new', jasmine.objectContaining({ name: 'clave.txt', mime: 'text/plain' }));
  });

  it('aplicar la plantilla de API key añade sus campos sin perder lo escrito', async () => {
    await component.ngOnInit();
    component.model.label = 'Mi clave';
    const tpl = component.templates.find(t => t.id === 'builtin:apiKey')!;
    component.applyTemplate(tpl);
    expect(component.model.kind).toBe('apiKey');
    expect(component.model.label).toBe('Mi clave');
    expect(component.model.customFields.length).toBe(3);
  });

  it('guarda una plantilla propia con un nombre escrito en la página', async () => {
    component.model.customFields = [{ name: 'Host', type: 'text', value: 'x' }];
    component.startSaveTemplate();
    component.templateName = 'Mi servidor';
    await component.saveAsTemplate();
    expect(api['saveTemplate']).toHaveBeenCalledWith(jasmine.objectContaining({ name: 'Mi servidor', fields: [{ name: 'Host', type: 'text' }] }));
  });
});
