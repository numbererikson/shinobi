import { describe, expect, it } from 'vitest';
import { callChecked, checkToolArgs } from './validate-args.js';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 20 },
    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
    minutes: { type: 'integer', minimum: 1, maximum: 1440 },
    ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
    notify: { type: 'boolean' },
    tags: { type: 'array', maxItems: 3, items: { type: 'string', maxLength: 10 } },
    depends_on: { type: 'array', items: { type: 'integer' } },
    due: { type: ['string', 'null'] },
    code: { type: 'string', pattern: '^[a-z]{3}$' },
    target: {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: { kind: { type: 'string', enum: ['device', 'group'] }, id: { type: 'integer' } },
    },
  },
};

const ok = (args: unknown): Record<string, unknown> => {
  const result = checkToolArgs(SCHEMA, args);
  if (!result.ok) throw new Error(`expected valid arguments, got: ${result.error}`);
  return result.args;
};
const refused = (args: unknown): string => {
  const result = checkToolArgs(SCHEMA, args);
  if (result.ok) throw new Error('expected a refusal');
  return result.error;
};

describe('checkToolArgs', () => {
  it('passes arguments the schema describes', () => {
    const args = { title: 'Ship it', priority: 'high', minutes: 30, ratio: 0.5, notify: true, tags: ['a', 'b'], due: null, target: { kind: 'device', id: 4 } };
    expect(ok(args)).toEqual(args);
  });

  it('refuses the wrong type, with the argument and the value named', () => {
    expect(refused({ title: 5, notify: 'maybe' })).toMatch(/argument 'notify' must be true or false \(got "maybe"\)/);
    expect(refused({ title: 'x', minutes: 'soon' })).toBe(`argument 'minutes' must be a whole number (got "soon")`);
    expect(refused({ title: 'x', minutes: 1.5 })).toMatch(/must be a whole number \(got 1.5\)/);
    expect(refused({ title: 'x', tags: 'a' })).toMatch(/argument 'tags' must be a list/);
    expect(refused({ title: 'x', target: [] })).toMatch(/argument 'target' must be an object \(got a list\)/);
    expect(refused('title')).toMatch(/the arguments must be an object/);
    expect(refused([{ title: 'x' }])).toMatch(/the arguments must be an object/);
  });

  it('refuses an unknown argument and says what the tool takes', () => {
    expect(refused({ title: 'x', project: 3 })).toBe(
      "unknown argument 'project' (this tool takes: title, priority, minutes, ratio, notify, tags, depends_on, due, code, target)",
    );
    expect(refused({ title: 'x', target: { kind: 'device', mac: 'aa' } })).toBe("unknown argument 'target.mac'");
  });

  it('refuses a missing required argument, at any depth', () => {
    expect(refused({})).toBe("argument 'title' is required");
    expect(refused({ title: 'x', target: {} })).toBe("argument 'target.kind' is required");
    expect(refused({ title: null })).toMatch(/argument 'title' must be text \(got null\)/);
  });

  it('enforces enum, range, length, pattern and list size', () => {
    expect(refused({ title: 'x', priority: 'urgent' })).toBe(`argument 'priority' must be one of: low, medium, high (got "urgent")`);
    expect(refused({ title: 'x', minutes: 0 })).toBe("argument 'minutes' must be at least 1 (got 0)");
    expect(refused({ title: 'x', minutes: 5000 })).toBe("argument 'minutes' must be at most 1440 (got 5000)");
    expect(refused({ title: 'x', ratio: 0 })).toMatch(/must be more than 0/);
    expect(refused({ title: 'x', ratio: 1 })).toMatch(/must be less than 1/);
    expect(refused({ title: '' })).toBe("argument 'title' must not be empty");
    expect(refused({ title: 'x'.repeat(21) })).toBe("argument 'title' must be at most 20 characters (got 21)");
    expect(refused({ title: 'x', code: 'ab1' })).toMatch(/argument 'code' does not have the expected form/);
    expect(refused({ title: 'x', tags: ['a', 'b', 'c', 'd'] })).toMatch(/argument 'tags' takes at most 3 items \(got 4\)/);
    expect(refused({ title: 'x', tags: ['fine', 'x'.repeat(11)] })).toMatch(/argument 'tags\[1\]' must be at most 10 characters/);
    expect(refused({ title: 'x', depends_on: [1, 'two'] })).toMatch(/argument 'depends_on\[1\]' must be a whole number/);
  });

  it('reads the spellings models and forms use', () => {
    expect(ok({ title: 'x', minutes: '30', ratio: '0.25', notify: 'true' })).toEqual({ title: 'x', minutes: 30, ratio: 0.25, notify: true });
    expect(ok({ title: 42 })).toEqual({ title: '42' });
    expect(ok({ title: 'x', tags: '["a","b"]', target: '{"kind":"group"}' })).toEqual({ title: 'x', tags: ['a', 'b'], target: { kind: 'group' } });
    expect(ok({ title: 'x', depends_on: ['7', 8] })).toEqual({ title: 'x', depends_on: [7, 8] });
    // A value read from text is still checked.
    expect(refused({ title: 'x', minutes: '5000' })).toMatch(/at most 1440/);
    expect(refused({ title: 'x', minutes: '3.5' })).toMatch(/must be a whole number/);
    expect(refused({ title: 'x', tags: '[{"a":1}]' })).toMatch(/argument 'tags\[0\]' must be text \(got an object\)/);
    expect(refused({ title: 'x', tags: '[not json' })).toMatch(/argument 'tags' must be a list/);
  });

  it('takes null for an optional argument as not given, and keeps it where the schema allows null', () => {
    expect(ok({ title: 'x', priority: null, minutes: undefined, due: null })).toEqual({ title: 'x', due: null });
    expect(Object.hasOwn(ok({ title: 'x', priority: null }), 'priority')).toBe(false);
  });

  it('does not let an argument name reach the prototype', () => {
    const hostile = JSON.parse('{"title":"x","__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}') as unknown;
    expect(refused(hostile)).toMatch(/unknown argument '__proto__'.*unknown argument 'constructor'/);

    // Even a schema that allows any extra argument does not take __proto__ ...
    const openSchema = { type: 'object', properties: { title: { type: 'string' } } };
    expect(checkToolArgs(openSchema, hostile)).toEqual({ ok: false, error: "unknown argument '__proto__'" });
    // ... and a property the schema did not declare is not found on Object.prototype.
    const open = checkToolArgs(openSchema, JSON.parse('{"title":"x","constructor":{"prototype":{"admin":true}},"toString":"x"}'));
    expect(open.ok).toBe(true);
    if (open.ok) {
      expect(Object.getPrototypeOf(open.args)).toBe(Object.prototype);
      expect(Object.hasOwn(open.args, 'constructor')).toBe(true);
      expect((open.args as { admin?: unknown }).admin).toBeUndefined();
    }
    expect(({} as { admin?: unknown }).admin).toBeUndefined();
  });

  it('keeps extra arguments when the schema allows them, checking them when it says how', () => {
    expect(checkToolArgs({ type: 'object', properties: {} }, { anything: 1 })).toEqual({ ok: true, args: { anything: 1 } });
    const typed = { type: 'object', properties: {}, additionalProperties: { type: 'integer' } };
    expect(checkToolArgs(typed, { a: '2' })).toEqual({ ok: true, args: { a: 2 } });
    expect(checkToolArgs(typed, { a: 'b' }).ok).toBe(false);
  });

  it('passes through what it cannot judge', () => {
    expect(checkToolArgs(undefined, { a: 1 })).toEqual({ ok: true, args: { a: 1 } });
    expect(checkToolArgs({ type: 'object', properties: {} }, undefined)).toEqual({ ok: true, args: {} });
    expect(checkToolArgs({ anyOf: [{ type: 'object' }] }, { a: 1 })).toEqual({ ok: true, args: { a: 1 } });
    const union = { type: 'object', additionalProperties: false, properties: { when: { oneOf: [{ type: 'string' }, { type: 'integer' }] }, odd: { type: 'string', pattern: '(' } } };
    expect(checkToolArgs(union, { when: { any: 'thing' }, odd: 'x' })).toEqual({ ok: true, args: { when: { any: 'thing' }, odd: 'x' } });
  });

  it('reports at most five problems', () => {
    const error = refused({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 });
    expect(error.split('; ').length).toBe(6);
    expect(error).toMatch(/and 3 more$/);
  });
});

describe('callChecked', () => {
  const tool = { inputSchema: SCHEMA, handler: (args: Record<string, unknown>) => args };

  it('hands the handler the checked arguments', () => {
    expect(callChecked(tool, { title: 'x', minutes: '5', priority: null })).toEqual({ title: 'x', minutes: 5 });
  });

  it('never calls the handler with arguments outside the schema', () => {
    let called = false;
    const guarded = { inputSchema: SCHEMA, handler: () => (called = true) };
    expect(() => callChecked(guarded, { title: 'x', minutes: 99999 })).toThrow(/invalid arguments: argument 'minutes' must be at most 1440/);
    expect(called).toBe(false);
  });
});
