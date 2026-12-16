import { createHash } from 'node:crypto';

/**
 * Folder-template manifests (source Microsoft365ConfigurationService.ValidateFolderTemplate, DefaultManifest and
 * SteManifest; docs/parity C03). Pure functions: no database, no Microsoft call.
 */
export const CLIENT_WORKSPACE = 'CLIENT_WORKSPACE';
export const ENGAGEMENT_WORKSPACE = 'ENGAGEMENT_WORKSPACE';
export type FolderTemplatePurpose = typeof CLIENT_WORKSPACE | typeof ENGAGEMENT_WORKSPACE;
export type FolderTemplateValidation = { purpose: FolderTemplatePurpose; canonicalManifestJson: string; manifestDigest: string; nodeCount: number };
export type TemplateCheck = { ok: true; value: FolderTemplateValidation } | { ok: false; message: string };

const ALLOWED_TOKENS = new Set(['{{CLIENT_CODE}}', '{{CLIENT_NAME}}', '{{ENGAGEMENT_CODE}}', '{{SERVICE}}', '{{PERIOD}}']);
const TOKEN_BUDGET: Record<string, number> = { '{{CLIENT_CODE}}': 64, '{{CLIENT_NAME}}': 120, '{{ENGAGEMENT_CODE}}': 64, '{{SERVICE}}': 40, '{{PERIOD}}': 20 };
const MAX_JSON_DEPTH = 16;
const invalid = (message: string): TemplateCheck => ({ ok: false, message });

/**
 * Structural pre-check matching the source parser's limits: a nesting depth above 16 or a repeated property name in one
 * object is not accepted. JSON.parse alone would keep the last duplicate silently.
 */
function structurallyValid(json: string): boolean {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      let j = i + 1, raw = '';
      for (; j < json.length && json[j] !== '"'; j++) {
        if (json[j] === '\\') { raw += json[j]! + (json[j + 1] ?? ''); j++; } else raw += json[j];
      }
      if (j >= json.length) return false;
      const top = stack[stack.length - 1];
      if (expectKey && top) {
        let key: string;
        try { key = JSON.parse(`"${raw}"`) as string; } catch { return false; }
        if (top.has(key)) return false;
        top.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === '{') {
      stack.push(new Set()); expectKey = true;
      if (stack.length > MAX_JSON_DEPTH) return false;
    } else if (c === '[') {
      stack.push(null);
      if (stack.length > MAX_JSON_DEPTH) return false;
    } else if (c === '}' || c === ']') {
      stack.pop(); expectKey = false;
    } else if (c === ',') {
      expectKey = stack[stack.length - 1] instanceof Set;
    }
  }
  return true;
}

function validFolderName(name: string): boolean {
  if (name.length < 1 || name.length > 120 || name === '.' || name === '..' || name.endsWith('.') || name.endsWith(' ')) return false;
  if (/[\u0000-\u001f\u007f-\u009f/\\:*?"<>|]/.test(name)) return false;
  for (let i = 0; i < name.length;) {
    if (name[i] === '}') return false;
    if (name[i] !== '{') { i++; continue; }
    if (name[i + 1] !== '{') return false;
    const end = name.indexOf('}}', i + 2);
    if (end < 0 || !ALLOWED_TOKENS.has(name.slice(i, end + 2))) return false;
    i = end + 2;
  }
  return true;
}

const expandedLength = (name: string) => Object.entries(TOKEN_BUDGET)
  .reduce((length, [token, budget]) => length + (name.split(token).length - 1) * budget, name.length);

type Count = { nodes: number };
function validateNode(node: unknown, keys: Set<string>, count: Count, depth: number, parentPathLength: number): string | null {
  if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 8) return 'Template folders must be bounded objects no deeper than eight levels.';
  const record = node as Record<string, unknown>;
  if (Object.keys(record).some(name => name !== 'key' && name !== 'name' && name !== 'children')) return 'Template folders may contain only key, name and children.';
  if (typeof record.key !== 'string' || typeof record.name !== 'string') return 'Every template folder requires a key and name.';
  const key = record.key.trim(), name = record.name.trim();
  if (key.length < 1 || key.length > 80 || !/^[\p{L}\p{Nd}._-]+$/u.test(key)) return 'Folder keys must use bounded letters, numbers, dots, dashes or underscores.';
  if (keys.has(key)) return 'Folder keys must be unique after normalization.';
  keys.add(key);
  if (!validFolderName(name)) return 'Folder names contain an invalid or unsafe path segment.';
  count.nodes++;
  const length = expandedLength(name);
  if (parentPathLength + 1 + length > 4000) return 'The decoded folder path exceeds the supported length budget.';
  if ('children' in record) {
    if (!Array.isArray(record.children)) return 'Folder children must be an array.';
    for (const child of record.children) {
      const problem = validateNode(child, keys, count, depth + 1, parentPathLength + 1 + length);
      if (problem) return problem;
    }
  }
  return null;
}

/** Sorted-key compact JSON, so the same manifest always yields the same digest. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function validateFolderTemplate(rawPurpose: string, manifestJson: string): TemplateCheck {
  const purpose = rawPurpose.trim().toUpperCase();
  if (purpose !== CLIENT_WORKSPACE && purpose !== ENGAGEMENT_WORKSPACE) return invalid('The folder-template purpose is not supported.');
  if (manifestJson.trim() === '' || manifestJson.length > 20_000) return invalid('The folder-template manifest is required and bounded.');
  let root: unknown;
  try {
    if (!structurallyValid(manifestJson)) throw new SyntaxError('structure');
    root = JSON.parse(manifestJson);
  } catch { return invalid('The folder-template manifest is not valid JSON.'); }
  if (!root || typeof root !== 'object' || Array.isArray(root) || !Array.isArray((root as Record<string, unknown>).nodes))
    return invalid('A template must contain a nodes array.');
  if (Object.keys(root).length !== 1) return invalid('The template root may contain only one nodes array.');
  const keys = new Set<string>(), count: Count = { nodes: 0 };
  for (const node of (root as { nodes: unknown[] }).nodes) {
    const problem = validateNode(node, keys, count, 1, 0);
    if (problem) return invalid(problem);
  }
  // The STE client manifest intentionally has no intermediate Engagements folder.
  if (count.nodes > 200 || (count.nodes === 0 && purpose !== CLIENT_WORKSPACE))
    return invalid('Engagement templates require 1–200 folders; client templates allow 0–200.');
  const canonicalManifestJson = canonical(root);
  return { ok: true, value: { purpose, canonicalManifestJson, manifestDigest: createHash('sha256').update(canonicalManifestJson, 'utf8').digest('hex'), nodeCount: count.nodes } };
}

/** Source DefaultManifest. */
export function defaultManifest(purpose: string): string {
  switch (purpose.trim().toUpperCase()) {
    case CLIENT_WORKSPACE:
      return '{"nodes":[{"key":"permanent","name":"00_Permanent","children":[{"key":"corporate","name":"01_Corporate_Records"},{"key":"terms","name":"02_Engagement_Terms"},{"key":"reference","name":"03_Shared_Reference"}]},{"key":"engagements","name":"Engagements"}]}';
    case ENGAGEMENT_WORKSPACE:
      return '{"nodes":[{"key":"acceptance","name":"01_Acceptance_Terms"},{"key":"planning","name":"02_Planning"},{"key":"pbc","name":"03_PBC_Data_Intake"},{"key":"accounting","name":"04_Accounting"},{"key":"working-papers","name":"05_Audit_Working_Papers"},{"key":"review","name":"06_Review_Completion"},{"key":"deliverables","name":"07_Draft_Deliverables"}]}';
    default:
      return '{"nodes":[]}';
  }
}

/** Source SteManifest: the /Client Name/Engagement Year/01-05 layout. */
export function steManifest(purpose: string): string {
  return purpose.trim().toUpperCase() === ENGAGEMENT_WORKSPACE
    ? '{"nodes":[{"key":"admin","name":"01_Administration & Planning"},{"key":"pbc","name":"02_Trial Balance & Schedules"},{"key":"fieldwork","name":"03_Fieldwork & Testing"},{"key":"drafts","name":"04_Drafts & Deliverables"},{"key":"archive","name":"05_Final Signed Archive"}]}'
    : '{"nodes":[]}';
}
