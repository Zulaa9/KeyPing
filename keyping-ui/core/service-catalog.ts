// Catálogo de servicios conocidos (2.1, núcleo compartido): plantillas de ficha por servicio y reglas
// locales para clasificar variables de un .env. Todo es local: no hay red ni datos de terceros. Las
// reglas solo miran el nombre de la variable y la FORMA del valor (prefijos públicos documentados por
// cada servicio); el valor nunca sale de aquí.
import type { CredentialRole, CustomFieldType } from './types';

export type CatalogField = {
  /** Nombre del campo, igual en es/en (términos del propio servicio) … */
  name?: string;
  /** … o clave de traducción si cambia con el idioma. */
  nameKey?: string;
  type: CustomFieldType;
  role?: CredentialRole;
  env?: string;
};

export type CatalogService = {
  id: string;
  /** Nombre de la ficha (marca, igual en todos los idiomas). */
  label: string;
  /** Icono del registro de iconos de la app, si lo hay. */
  icon?: string;
  loginUrl?: string;
  /** Prefijos de variable que lo identifican (en MAYÚSCULAS). */
  envPrefixes: string[];
  /** Forma de valores propios del servicio. */
  valuePatterns?: RegExp[];
  fields: CatalogField[];
};

export const SERVICE_CATALOG: readonly CatalogService[] = [
  {
    id: 'meta', label: 'Meta', icon: 'meta', loginUrl: 'https://business.facebook.com/',
    envPrefixes: ['META_', 'WHATSAPP_', 'WA_', 'FACEBOOK_', 'FB_', 'INSTAGRAM_'],
    valuePatterns: [/^EAA[A-Za-z0-9]{20,}$/],
    fields: [
      { nameKey: 'svc.f.permanentToken', type: 'hidden', role: 'token', env: 'WHATSAPP_TOKEN' },
      { nameKey: 'svc.f.appSecret', type: 'hidden', role: 'secret', env: 'META_APP_SECRET' },
      { nameKey: 'svc.f.appId', type: 'text', role: 'id', env: 'META_APP_ID' },
      { name: 'Phone number ID', type: 'text', role: 'id', env: 'WHATSAPP_PHONE_NUMBER_ID' },
      { name: 'WABA ID', type: 'text', role: 'id', env: 'WHATSAPP_BUSINESS_ACCOUNT_ID' },
      { nameKey: 'svc.f.webhookVerifyToken', type: 'hidden', role: 'token', env: 'WHATSAPP_VERIFY_TOKEN' }
    ]
  },
  {
    id: 'twilio', label: 'Twilio', icon: 'twilio', loginUrl: 'https://console.twilio.com/',
    envPrefixes: ['TWILIO_'],
    valuePatterns: [/^AC[0-9a-f]{32}$/, /^SK[0-9a-f]{32}$/],
    fields: [
      { name: 'Account SID', type: 'text', role: 'id', env: 'TWILIO_ACCOUNT_SID' },
      { name: 'Auth token', type: 'hidden', role: 'token', env: 'TWILIO_AUTH_TOKEN' },
      { nameKey: 'svc.f.phoneNumber', type: 'text', role: 'id', env: 'TWILIO_PHONE_NUMBER' },
      { name: 'API key SID', type: 'text', role: 'id', env: 'TWILIO_API_KEY' },
      { name: 'API key secret', type: 'hidden', role: 'secret', env: 'TWILIO_API_SECRET' }
    ]
  },
  {
    id: 'supabase', label: 'Supabase', icon: 'supabase', loginUrl: 'https://supabase.com/dashboard',
    envPrefixes: ['SUPABASE_', 'NEXT_PUBLIC_SUPABASE_', 'VITE_SUPABASE_'],
    valuePatterns: [/^sb_(publishable|secret)_/, /\.supabase\.(co|com)\b/],
    fields: [
      { nameKey: 'svc.f.projectUrl', type: 'text', role: 'id', env: 'SUPABASE_URL' },
      { name: 'Anon / publishable key', type: 'hidden', role: 'apiKey', env: 'SUPABASE_ANON_KEY' },
      { name: 'Service role key', type: 'hidden', role: 'secret', env: 'SUPABASE_SERVICE_ROLE_KEY' },
      { nameKey: 'tpl.field.connectionString', type: 'hidden', role: 'secret', env: 'DATABASE_URL' },
      { nameKey: 'svc.f.dbPassword', type: 'hidden', role: 'password' }
    ]
  },
  {
    id: 'vercel', label: 'Vercel', icon: 'vercel', loginUrl: 'https://vercel.com/',
    envPrefixes: ['VERCEL_'],
    fields: [
      { nameKey: 'svc.f.accessToken', type: 'hidden', role: 'token', env: 'VERCEL_TOKEN' },
      { nameKey: 'svc.f.teamId', type: 'text', role: 'id', env: 'VERCEL_ORG_ID' },
      { nameKey: 'svc.f.projectId', type: 'text', role: 'id', env: 'VERCEL_PROJECT_ID' }
    ]
  },
  {
    id: 'anthropic', label: 'Anthropic', icon: 'anthropic', loginUrl: 'https://console.anthropic.com/',
    envPrefixes: ['ANTHROPIC_', 'CLAUDE_'],
    valuePatterns: [/^sk-ant-/],
    fields: [{ name: 'API key', type: 'hidden', role: 'apiKey', env: 'ANTHROPIC_API_KEY' }]
  },
  {
    id: 'openai', label: 'OpenAI', icon: 'openai', loginUrl: 'https://platform.openai.com/',
    envPrefixes: ['OPENAI_'],
    valuePatterns: [/^sk-(proj-|svcacct-)[A-Za-z0-9_-]{20,}$/],
    fields: [{ name: 'API key', type: 'hidden', role: 'apiKey', env: 'OPENAI_API_KEY' }]
  },
  {
    id: 'deepgram', label: 'Deepgram', loginUrl: 'https://console.deepgram.com/',
    envPrefixes: ['DEEPGRAM_'],
    fields: [{ name: 'API key', type: 'hidden', role: 'apiKey', env: 'DEEPGRAM_API_KEY' }]
  },
  {
    id: 'elevenlabs', label: 'ElevenLabs', icon: 'elevenlabs', loginUrl: 'https://elevenlabs.io/app',
    envPrefixes: ['ELEVENLABS_', 'ELEVEN_LABS_', 'XI_'],
    fields: [
      { name: 'API key', type: 'hidden', role: 'apiKey', env: 'ELEVENLABS_API_KEY' },
      { name: 'Agent ID', type: 'text', role: 'id', env: 'ELEVENLABS_AGENT_ID' }
    ]
  },
  {
    id: 'fly', label: 'Fly.io', loginUrl: 'https://fly.io/dashboard',
    envPrefixes: ['FLY_'],
    valuePatterns: [/^FlyV1 /, /^fm[12]_/],
    fields: [
      { nameKey: 'svc.f.deployToken', type: 'hidden', role: 'token', env: 'FLY_API_TOKEN' },
      { nameKey: 'svc.f.appName', type: 'text', role: 'id', env: 'FLY_APP_NAME' }
    ]
  },
  {
    id: 'cloudflare', label: 'Cloudflare', icon: 'cloudflare', loginUrl: 'https://dash.cloudflare.com/',
    envPrefixes: ['CLOUDFLARE_', 'CF_'],
    fields: [
      { name: 'API token', type: 'hidden', role: 'token', env: 'CLOUDFLARE_API_TOKEN' },
      { name: 'Account ID', type: 'text', role: 'id', env: 'CLOUDFLARE_ACCOUNT_ID' },
      { name: 'Deploy hook', type: 'hidden', role: 'secret', env: 'CLOUDFLARE_PAGES_DEPLOY_HOOK' }
    ]
  },
  {
    id: 'google', label: 'Google Cloud', icon: 'google', loginUrl: 'https://console.cloud.google.com/',
    envPrefixes: ['GOOGLE_', 'GCAL_', 'GCP_', 'GCLOUD_', 'FIREBASE_'],
    valuePatterns: [/"type"\s*:\s*"service_account"/, /^AIza[0-9A-Za-z_-]{30,}$/],
    fields: [
      { nameKey: 'svc.f.serviceAccountEmail', type: 'text', role: 'id', env: 'GOOGLE_CLIENT_EMAIL' },
      { nameKey: 'svc.f.serviceAccountKey', type: 'hidden', role: 'secret', env: 'GOOGLE_SERVICE_ACCOUNT_JSON' }
    ]
  },
  {
    id: 'microsoft', label: 'Microsoft Entra / Azure', icon: 'microsoft', loginUrl: 'https://entra.microsoft.com/',
    envPrefixes: ['AZURE_', 'ENTRA_', 'MSSTORE_', 'MICROSOFT_', 'MS_'],
    fields: [
      { name: 'Tenant ID', type: 'text', role: 'id', env: 'AZURE_TENANT_ID' },
      { name: 'Client ID', type: 'text', role: 'id', env: 'AZURE_CLIENT_ID' },
      { name: 'Client secret', type: 'hidden', role: 'secret', env: 'AZURE_CLIENT_SECRET' }
    ]
  },
  {
    id: 'github', label: 'GitHub', icon: 'github', loginUrl: 'https://github.com/login',
    envPrefixes: ['GITHUB_', 'GH_'],
    valuePatterns: [/^(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}$/, /^github_pat_/],
    fields: [
      { nameKey: 'svc.f.accessToken', type: 'hidden', role: 'token', env: 'GITHUB_TOKEN' },
      { nameKey: 'svc.f.recoveryCodes', type: 'hidden', role: 'other' }
    ]
  },
  {
    id: 'stripe', label: 'Stripe', icon: 'stripe', loginUrl: 'https://dashboard.stripe.com/',
    envPrefixes: ['STRIPE_'],
    valuePatterns: [/^(sk|pk|rk)_(live|test)_/, /^whsec_/],
    fields: [
      { nameKey: 'svc.f.secretKey', type: 'hidden', role: 'secret', env: 'STRIPE_SECRET_KEY' },
      { nameKey: 'svc.f.publishableKey', type: 'text', role: 'apiKey', env: 'STRIPE_PUBLISHABLE_KEY' },
      { nameKey: 'svc.f.webhookSecret', type: 'hidden', role: 'secret', env: 'STRIPE_WEBHOOK_SECRET' }
    ]
  },
  {
    id: 'smtp', label: 'SMTP', loginUrl: undefined,
    envPrefixes: ['SMTP_', 'MAIL_', 'EMAIL_', 'BREVO_', 'SENDGRID_', 'RESEND_', 'MAILGUN_', 'POSTMARK_'],
    valuePatterns: [/^xkeysib-/, /^SG\.[A-Za-z0-9_-]{16,}\./, /^smtps?:\/\//],
    fields: [
      { nameKey: 'tpl.field.host', type: 'text', role: 'id', env: 'SMTP_HOST' },
      { nameKey: 'tpl.field.port', type: 'text', role: 'id', env: 'SMTP_PORT' },
      { nameKey: 'svc.f.user', type: 'text', role: 'id', env: 'SMTP_USER' },
      { nameKey: 'svc.f.smtpKey', type: 'hidden', role: 'password', env: 'SMTP_PASSWORD' }
    ]
  }
];

export function catalogService(id: string | undefined): CatalogService | undefined {
  return id ? SERVICE_CATALOG.find(s => s.id === id) : undefined;
}

// ---- Lectura de un .env ----

export type EnvPair = { name: string; value: string; line: number };

/**
 * Lee un texto con formato .env (también `export X=…`, comentarios, comillas simples, dobles o
 * invertidas y valores de varias líneas entre comillas). Las líneas que no son asignaciones se ignoran.
 * Con comillas dobles se entienden `\n`, `\r` y `\t` como hace dotenv.
 */
export function parseEnvText(text: string): EnvPair[] {
  const out: EnvPair[] = [];
  if (typeof text !== 'string') return out;
  const src = text.replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    // El nombre debe ser una variable de entorno válida (la misma regla que al guardar y exportar, máx. 128):
    // «MI-VAR» o «a.b» no lo son y, guardadas, dejaban una credencial que ya no se podía editar.
    // Se reconoce la asignación con cualquier nombre «razonable» para consumir bien un valor de varias líneas,
    // y después se descarta si el nombre no es válido: así sus líneas siguientes no se leen como variables.
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]{0,254})\s*[=:]\s?(.*)$/.exec(raw);
    if (!m || /^\s*#/.test(raw)) continue;
    const name = m[1];
    const validName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name);
    let rest = m[2];
    let value: string;
    const q = rest.trimStart()[0];
    if (q === '"' || q === "'" || q === '`') {
      rest = rest.trimStart();
      let body = rest.slice(1);
      const startLine = i;
      let end = body.indexOf(q);
      while (end < 0 && i + 1 < lines.length) {
        i++;
        body += '\n' + lines[i];
        end = body.indexOf(q);
      }
      if (end < 0) { i = startLine; value = rest.slice(1); }
      else value = body.slice(0, end);
      // Como dotenv: dentro de comillas dobles solo se deshacen \n y \r (un \t se queda tal cual).
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
      if (validName) out.push({ name, value, line: startLine + 1 });
      continue;
    }
    // Comentario al final: primer « #» precedido de espacio. Búsqueda lineal: la expresión /\s+#.*$/
    // era cuadrática con líneas llenas de espacios y congelaba la app con un .env malicioso.
    let cut = -1;
    for (let k = rest.indexOf('#'); k >= 0; k = rest.indexOf('#', k + 1)) {
      if (k > 0 && /\s/.test(rest[k - 1])) { cut = k; break; }
    }
    value = (cut >= 0 ? rest.slice(0, cut) : rest).trim();
    if (validName) out.push({ name, value, line: i + 1 });
  }
  return out;
}

// ---- Clasificación ----

export type EnvClassification = {
  serviceId: string | null;
  /** Nombre legible de la credencial («Auth token», «Phone number ID»). */
  fieldName: string;
  role: CredentialRole;
  type: 'text' | 'hidden';
  /** Entorno deducido del propio valor (claves «test» / «live»), si lo hay. */
  environmentHint?: 'producción' | 'pruebas';
};

const ACRONYMS = new Set(['ID', 'SID', 'URL', 'API', 'JWT', 'SMTP', 'DB', 'SSH', 'WABA', 'JSON', 'OAUTH', 'IP', 'URI', 'DSN', 'AI', 'TTS', 'STT']);

/** «WHATSAPP_PHONE_NUMBER_ID» sin el prefijo del servicio → «Phone number ID». */
export function humanizeEnvName(name: string, prefix = ''): string {
  let base = name.toUpperCase().startsWith(prefix) ? name.slice(prefix.length) : name;
  base = base.replace(/^(NEXT_PUBLIC_|VITE_|PUBLIC_)/i, '');
  if (!base) base = name;
  const words = base.split(/[_.-]+/).filter(Boolean);
  return words
    .map((w, i) => {
      const up = w.toUpperCase();
      if (ACRONYMS.has(up)) return up;
      const low = w.toLowerCase();
      return i === 0 ? low.charAt(0).toUpperCase() + low.slice(1) : low;
    })
    .join(' ') || name;
}

function roleFromName(name: string, value: string): CredentialRole {
  const n = name.toUpperCase();
  if (/(_|^)(PASSWORD|PASS|PWD)$/.test(n)) return 'password';
  if (/(_|^)TOKEN$/.test(n) || /_TOKEN_/.test(n)) return 'token';
  if (/(_|^)(SECRET|SECRET_KEY|PRIVATE_KEY|SIGNING_SECRET)$/.test(n) || /SERVICE_ROLE/.test(n)) return 'secret';
  if (/(_|^)(API_KEY|KEY|ACCESS_KEY)$/.test(n)) return 'apiKey';
  if (/(_|^)(ID|SID|ACCOUNT|NUMBER|PHONE|USER|USERNAME|EMAIL|HOST|PORT|REGION|NAME|PROJECT)$/.test(n)) return 'id';
  if (/(_|^)(URL|URI|DSN|ENDPOINT)$/.test(n)) return hasCredentialsInUrl(value) ? 'secret' : 'id';
  return 'other';
}

function hasCredentialsInUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(value.trim());
}

/** Clasifica una variable: servicio, nombre legible, tipo y si se muestra u oculta. */
export function classifyEnvVar(name: string, value: string): EnvClassification {
  const upper = name.toUpperCase();
  let service: CatalogService | undefined;
  let prefix = '';
  for (const s of SERVICE_CATALOG) {
    const p = s.envPrefixes.find(pre => upper.startsWith(pre));
    if (p && p.length > prefix.length) { service = s; prefix = p; }
  }
  if (!service && value) {
    service = SERVICE_CATALOG.find(s => s.valuePatterns?.some(re => re.test(value.trim())));
  }
  // DATABASE_URL y similares: si apuntan a Supabase son de Supabase.
  if (!service && /(DATABASE|POSTGRES|DB)_?(URL|URI|DSN)?$/i.test(upper) && /supabase/i.test(value)) {
    service = catalogService('supabase');
  }
  // Si el nombre coincide con un campo de plantilla, se usa su nombre legible.
  const tplField = service?.fields.find(f => f.env && f.env === upper);
  let role: CredentialRole = tplField?.role ?? roleFromName(upper, value);
  if (role === 'other' && service?.valuePatterns?.some(re => re.test(value.trim()))) role = 'apiKey';
  const visible = role === 'id' && !hasCredentialsInUrl(value) && value.length <= 512;
  const out: EnvClassification = {
    serviceId: service?.id ?? null,
    fieldName: tplField?.name ?? humanizeEnvName(name, prefix),
    role,
    type: visible ? 'text' : 'hidden'
  };
  if (/^(sk|pk|rk)_test_/.test(value)) out.environmentHint = 'pruebas';
  else if (/^(sk|pk|rk)_live_/.test(value)) out.environmentHint = 'producción';
  return out;
}

/** Clave de traducción o nombre de un campo de catálogo. */
export function catalogFieldName(f: CatalogField, t: (key: string) => string): string {
  return f.name ?? (f.nameKey ? t(f.nameKey) : '');
}
