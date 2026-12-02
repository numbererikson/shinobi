/**
 * Checks the arguments of a tool call against the tool's inputSchema before
 * its handler runs. The schema is what every MCP client is shown, so it is the
 * contract: a value outside it (wrong type, unknown argument, number out of
 * range, text too long) is refused with a message the caller can act on. This
 * holds for built-in and plugin tools, whoever calls them: an MCP client, a
 * button on a plugin page, a button on a notification.
 *
 * Checked: type, enum, const, required, properties, additionalProperties,
 * items, minimum, maximum, exclusiveMinimum, exclusiveMaximum, minLength,
 * maxLength, pattern, minItems, maxItems. A schema (or a part of one) that
 * uses anyOf, oneOf, allOf, not, if or $ref is passed through unchecked.
 *
 * Callers are language models and HTML forms, so three spellings are accepted:
 * - text that spells a number or a boolean where the schema wants one, and a
 *   number where it wants text;
 * - a JSON-encoded array or object where the schema wants one;
 * - null for an optional argument, which means "not given".
 */

type Schema = Record<string, unknown>;

export type ArgsCheck = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

const UNCHECKED_KEYWORDS = ['anyOf', 'oneOf', 'allOf', 'not', 'if', '$ref'];
const MAX_REPORTED = 5;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeList(type: unknown): string[] | null {
  if (typeof type === 'string') return [type];
  if (Array.isArray(type)) {
    const names = type.filter((t): t is string => typeof t === 'string');
    return names.length > 0 ? names : null;
  }
  return null;
}

function isType(type: string, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
    case 'null':
      return value === null;
    default:
      return true; // a type this check does not know is not a reason to refuse
  }
}

/** The value in the spelling the schema asks for, or unchanged when it cannot be read that way. */
function coerce(types: string[], value: unknown): unknown {
  if (types.some((t) => isType(t, value))) return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if ((types.includes('number') || types.includes('integer')) && /^-?\d+(\.\d+)?$/.test(text)) {
      const n = Number(text);
      if (Number.isFinite(n) && (types.includes('number') || Number.isInteger(n))) return n;
    }
    if (types.includes('boolean') && (text === 'true' || text === 'false')) return text === 'true';
    if ((types.includes('array') && text.startsWith('[')) || (types.includes('object') && text.startsWith('{'))) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (types.some((t) => (t === 'array' || t === 'object') && isType(t, parsed))) return parsed;
      } catch {
        // not JSON: reported as the wrong type below
      }
    }
  }
  if (typeof value === 'number' && Number.isFinite(value) && types.includes('string')) return String(value);
  return value;
}

const A_TYPE: Record<string, string> = {
  string: 'text',
  number: 'a number',
  integer: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
  null: 'null',
};

function show(value: unknown): string {
  if (Array.isArray(value)) return 'a list';
  if (isPlainObject(value)) return 'an object';
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

const named = (path: string): string => (path === '' ? 'the arguments' : `argument '${path}'`);

function check(schema: Schema, value: unknown, path: string, errors: string[]): unknown {
  if (UNCHECKED_KEYWORDS.some((k) => k in schema)) return value;

  const types = typeList(schema['type']);
  let v = value;
  if (types) {
    v = coerce(types, value);
    if (!types.some((t) => isType(t, v))) {
      errors.push(`${named(path)} must be ${types.map((t) => A_TYPE[t] ?? t).join(' or ')} (got ${show(value)})`);
      return value;
    }
  }

  const allowed = schema['enum'];
  if (Array.isArray(allowed) && !allowed.includes(v)) {
    errors.push(`${named(path)} must be one of: ${allowed.map((a) => String(a)).join(', ')} (got ${show(value)})`);
    return v;
  }
  if ('const' in schema && schema['const'] !== v) {
    errors.push(`${named(path)} must be ${show(schema['const'])} (got ${show(value)})`);
    return v;
  }

  if (typeof v === 'number') {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
    if (typeof minimum === 'number' && v < minimum) errors.push(`${named(path)} must be at least ${minimum} (got ${v})`);
    if (typeof maximum === 'number' && v > maximum) errors.push(`${named(path)} must be at most ${maximum} (got ${v})`);
    if (typeof exclusiveMinimum === 'number' && v <= exclusiveMinimum) errors.push(`${named(path)} must be more than ${exclusiveMinimum} (got ${v})`);
    if (typeof exclusiveMaximum === 'number' && v >= exclusiveMaximum) errors.push(`${named(path)} must be less than ${exclusiveMaximum} (got ${v})`);
  }

  if (typeof v === 'string') {
    const { minLength, maxLength, pattern } = schema;
    if (typeof minLength === 'number' && v.length < minLength) {
      errors.push(minLength === 1 ? `${named(path)} must not be empty` : `${named(path)} must be at least ${minLength} characters (got ${v.length})`);
    }
    if (typeof maxLength === 'number' && v.length > maxLength) errors.push(`${named(path)} must be at most ${maxLength} characters (got ${v.length})`);
    if (typeof pattern === 'string') {
      let matches = true;
      try {
        matches = new RegExp(pattern, 'u').test(v);
      } catch {
        matches = true; // a pattern this engine cannot read is the schema's fault, not the caller's
      }
      if (!matches) errors.push(`${named(path)} does not have the expected form (${pattern})`);
    }
  }

  if (Array.isArray(v)) {
    const { minItems, maxItems, items } = schema;
    if (typeof minItems === 'number' && v.length < minItems) errors.push(`${named(path)} needs at least ${minItems} item${minItems === 1 ? '' : 's'} (got ${v.length})`);
    if (typeof maxItems === 'number' && v.length > maxItems) errors.push(`${named(path)} takes at most ${maxItems} item${maxItems === 1 ? '' : 's'} (got ${v.length})`);
    if (isPlainObject(items)) return v.map((item, i) => check(items, item, `${path}[${i}]`, errors));
    return v;
  }

  if (isPlainObject(v) && (types?.includes('object') || isPlainObject(schema['properties']))) return checkObject(schema, v, path, errors);
  return v;
}

function checkObject(schema: Schema, value: Record<string, unknown>, path: string, errors: string[]): Record<string, unknown> {
  const properties = isPlainObject(schema['properties']) ? schema['properties'] : {};
  const required = Array.isArray(schema['required']) ? schema['required'].filter((r): r is string => typeof r === 'string') : [];
  const extra = schema['additionalProperties'];
  const out: Record<string, unknown> = {};
  // defineProperty, not assignment: a key named __proto__ must stay a plain key.
  const keep = (key: string, kept: unknown): void => {
    Object.defineProperty(out, key, { value: kept, enumerable: true, writable: true, configurable: true });
  };

  for (const [key, raw] of Object.entries(value)) {
    const childPath = path === '' ? key : `${path}.${key}`;
    // Never an argument, whatever the schema allows: a handler that copies its
    // arguments with Object.assign would take it for the copy's prototype.
    if (key === '__proto__') {
      errors.push(`unknown argument '${childPath}'`);
      continue;
    }
    const sub = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!isPlainObject(sub)) {
      if (extra === false) {
        const takes = Object.keys(properties);
        errors.push(`unknown argument '${childPath}'${path === '' ? ` (this tool takes: ${takes.length > 0 ? takes.join(', ') : 'no arguments'})` : ''}`);
      } else {
        keep(key, isPlainObject(extra) ? check(extra, raw, childPath, errors) : raw);
      }
      continue;
    }
    const nullable = typeList(sub['type'])?.includes('null') ?? false;
    if ((raw === null || raw === undefined) && !required.includes(key) && !nullable) continue; // "not given"
    keep(key, check(sub, raw, childPath, errors));
  }

  for (const key of required) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) errors.push(`${named(path === '' ? key : `${path}.${key}`)} is required`);
  }
  return out;
}

export function checkToolArgs(inputSchema: unknown, rawArgs: unknown): ArgsCheck {
  if (rawArgs !== undefined && rawArgs !== null && !isPlainObject(rawArgs)) {
    return { ok: false, error: `the arguments must be an object (got ${show(rawArgs)})` };
  }
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  if (!isPlainObject(inputSchema)) return { ok: true, args };

  const errors: string[] = [];
  const checked = check(inputSchema, args, '', errors);
  if (errors.length > 0) {
    const shown = errors.slice(0, MAX_REPORTED).join('; ');
    return { ok: false, error: errors.length > MAX_REPORTED ? `${shown}; and ${errors.length - MAX_REPORTED} more` : shown };
  }
  return { ok: true, args: isPlainObject(checked) ? checked : args };
}

export interface CheckedTool {
  inputSchema: unknown;
  handler: (args: Record<string, unknown>) => unknown | Promise<unknown>;
}

/** Run a tool the way every caller must: arguments checked first, then the handler. */
export function callChecked(tool: CheckedTool, rawArgs: unknown): unknown | Promise<unknown> {
  const checked = checkToolArgs(tool.inputSchema, rawArgs);
  if (!checked.ok) throw new Error(`invalid arguments: ${checked.error}`);
  return tool.handler(checked.args);
}
