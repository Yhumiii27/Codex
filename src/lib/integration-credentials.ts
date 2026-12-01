// The variables that hold the credentials of the integration endpoints (lib/server-auth.ts), apart from it so that the
// configuration check (lib/config-check.ts) reads them as the endpoints do, without loading the database.

export type Endpoint = 'import' | 'documents' | 'vigie' | 'registry' | 'cursus';

export const ENDPOINTS: Record<Endpoint, { token: string; secret: string | null; route: string }> = {
  import: { token: 'CODEX_IMPORT_TOKEN', secret: 'CODEX_IMPORT_SECRET', route: 'POST /api/import' },
  documents: { token: 'CODEX_DOCUMENTS_TOKEN', secret: 'CODEX_DOCUMENTS_SECRET', route: 'POST /api/documents' },
  vigie: { token: 'VIGIE_WEBHOOK_TOKEN', secret: 'VIGIE_WEBHOOK_SECRET', route: 'POST /api/integrations/vigie' },
  registry: { token: 'CODEX_REGISTRY_TOKEN', secret: null, route: 'GET /api/registry' },
  // Cursus's own credentials (request « lot 16 »): its records filed by POST /api/documents, read and destroyed by
  // GET /api/documents/{id}/file and POST /api/documents/{id}/destroy. Cursus is told by its token: it is required.
  cursus: { token: 'CODEX_CURSUS_TOKEN', secret: 'CODEX_CURSUS_SECRET', route: 'Cursus: POST /api/documents, GET /api/documents/{id}/file, POST /api/documents/{id}/destroy' },
};

type Env = Readonly<Record<string, string | undefined>>;

// ── Applications that file documents (POST /api/documents), each told by its own token ──

/**
 * The applications of the suite that may file documents with POST /api/documents, by their code in Norma's registry
 * (norma/registre/outils.json), Codex itself and Cursus left out: Cursus files its records with its own credentials
 * (CODEX_CURSUS_TOKEN). The `sourceRef` of a deposit starts with this code.
 */
export const DEPOSIT_APPS = ['keystone', 'vigie', 'arche', 'crucible', 'clavis', 'matrix', 'modulus', 'vector', 'ingenium'] as const;
export type DepositTool = (typeof DEPOSIT_APPS)[number];

/**
 * The applications that may file a document under legal hold (`legalHold: true`): Arche, for the frozen versions of its
 * gate files (its request CX-07, decision D-29). Any other one is refused (docs/api.md).
 */
export const LEGAL_HOLD_APPS: ReadonlySet<DepositTool> = new Set<DepositTool>(['arche']);

/**
 * CODEX_DOCUMENTS_TOKENS: one token per application, `tool=token` pairs separated by commas (`arche=…,ingenium=…`); the
 * same tool may be given twice during a rotation of its token. Set, it replaces CODEX_DOCUMENTS_TOKEN (and its _NEXT),
 * which no longer opens the endpoint; unset, the single shared token is still accepted, its caller unknown (transition).
 */
export const DOCUMENTS_TOKENS = 'CODEX_DOCUMENTS_TOKENS';

export type AppToken = { tool: DepositTool; token: string };
export type AppTokensProblem = { entry: number; reason: 'malformed' | 'unknown_tool' | 'cursus' };

/** The pairs of CODEX_DOCUMENTS_TOKENS, read as the endpoint reads them, and those it ignores (by position, never by value). */
export function parseAppTokens(raw: string | undefined): { pairs: AppToken[]; problems: AppTokensProblem[] } {
  const pairs: AppToken[] = [];
  const problems: AppTokensProblem[] = [];
  const entries = (raw ?? '').split(',').map((x) => x.trim());
  entries.forEach((entry, i) => {
    if (!entry) return;
    const at = entry.indexOf('=');
    const tool = at > 0 ? entry.slice(0, at).trim().toLowerCase() : '';
    const token = at > 0 ? entry.slice(at + 1).trim() : '';
    if (!tool || !token) problems.push({ entry: i + 1, reason: 'malformed' });
    else if (tool === 'cursus') problems.push({ entry: i + 1, reason: 'cursus' });
    else if (!(DEPOSIT_APPS as readonly string[]).includes(tool)) problems.push({ entry: i + 1, reason: 'unknown_tool' });
    else pairs.push({ tool: tool as DepositTool, token });
  });
  return { pairs, problems };
}

/** Whether CODEX_DOCUMENTS_TOKENS is set (whatever it holds): the deposit then tells each application by its token. */
export function appTokensSet(env: Env = process.env): boolean {
  return !!env[DOCUMENTS_TOKENS]?.trim();
}

/** The values of a variable and of its _NEXT, trimmed, empty ones left out. */
export function valuesOf(name: string, env: Env = process.env): string[] {
  return [...new Set([env[name], env[`${name}_NEXT`]].map((v) => v?.trim() ?? '').filter(Boolean))];
}

/** The tokens and secrets an endpoint accepts. */
export function credentialsOf(endpoint: Endpoint, env: Env = process.env): { tokens: string[]; secrets: string[] } {
  const e = ENDPOINTS[endpoint];
  const secrets = e.secret ? valuesOf(e.secret, env) : [];
  // The deposit with one token per application: only those tokens open it (CODEX_DOCUMENTS_TOKEN no longer does).
  if (endpoint === 'documents' && appTokensSet(env)) return { tokens: [...new Set(parseAppTokens(env[DOCUMENTS_TOKENS]).pairs.map((p) => p.token))], secrets };
  return { tokens: valuesOf(e.token, env), secrets };
}

export const DEFAULT_WINDOW_S = 300;

/** CODEX_SIGNATURE_WINDOW_S: seconds a signed request stays valid either way of its timestamp, 30 to 3600, 300 by default. */
export function signatureWindow(env: Env = process.env): number {
  const raw = env.CODEX_SIGNATURE_WINDOW_S?.trim();
  const n = raw && /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  return n >= 30 && n <= 3600 ? n : DEFAULT_WINDOW_S;
}
