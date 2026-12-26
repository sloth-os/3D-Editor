import type { z } from 'zod';
import { hexLinear, linearHex } from '../sets/palette';
import { suggestNames } from './params-check';

/*
 * Values of parameters as callers write them: a colour may be '#rrggbb' or scene-linear [r, g, b] wherever a
 * parameter is one, whichever its schema keeps. And what a refusal says of a value that does not fit.
 */

type Issue = z.core.$ZodIssue;
type Path = readonly PropertyKey[];

const HEX = /^#[0-9a-f]{6}$/i;
/** Names of parameters that are colours. */
const COLOUR_NAME = /colou?r|skin|tint|palette|^inside$/i;
/** The placeholders of proposed calls: "<title>". */
const PLACEHOLDER = /^<[^<>]+>$/;
/** An enum as long as this is not listed whole when it has something like the value. */
const LONG_LIST = 60;

const at = (input: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (v, k) => (v && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[k] : undefined),
    input,
  );

/** A copy with another value at a path. */
function withValue(input: unknown, path: Path, value: unknown): unknown {
  if (!path.length) return value;
  const [k, ...rest] = path;
  if (Array.isArray(input)) return input.map((v, i) => (i === k ? withValue(v, rest, value) : v));
  const o = input as Record<PropertyKey, unknown>;
  return { ...o, [k]: withValue(o[k], rest, value) };
}

/** A colour in the other notation; undefined for what is none. */
function otherNotation(v: unknown): unknown {
  if (typeof v === 'string') return HEX.test(v) ? hexLinear(v) : undefined;
  if (!Array.isArray(v) || v.length < 3 || v.length > 4) return undefined;
  return v.every((x) => typeof x === 'number' && x >= 0 && x <= 1)
    ? linearHex([v[0], v[1], v[2]])
    : undefined;
}

/**
 * Parses parameters; a colour that is refused in one notation is read in the other: '#c8102e' where linear numbers
 * are kept, [0.58, 0.01, 0.03] where '#rrggbb' is.
 */
export function parseValues(schema: z.ZodType, input: unknown): z.ZodSafeParseResult<unknown> {
  const first = schema.safeParse(input);
  if (first.success) return first;
  let changed = input;
  for (const { path } of first.error.issues) {
    const v = at(input, path);
    const named = path.some((k) => typeof k === 'string' && COLOUR_NAME.test(k));
    const other = named ? otherNotation(v) : undefined;
    if (other !== undefined) changed = withValue(changed, path, other);
  }
  if (changed === input) return first;
  const second = schema.safeParse(changed);
  if (second.success) return second;
  // a colour with its alpha
  let four = changed;
  for (const { path } of second.error.issues) {
    const v = at(changed, path);
    if (Array.isArray(v) && v.length === 3 && typeof at(input, path) === 'string')
      four = withValue(four, path, [...(v as number[]), 1]);
  }
  const third = four === changed ? second : schema.safeParse(four);
  // what is wrong is told of what was sent
  return third.success ? third : first;
}

/** What is wrong with a value, in words that say what fits. */
export function describeIssue(issue: Issue, input: unknown): string {
  const value = at(input, issue.path);
  const where = issue.path.join('.') || '(root)';
  if (typeof value === 'string' && PLACEHOLDER.test(value))
    return `${where}: '${value}' is a placeholder: put the value there`;
  if (issue.code === 'invalid_format' && 'pattern' in issue && /0-9a-f.*\{6\}/i.test(String(issue.pattern)))
    return `${where}: a colour is '#rrggbb', such as '#3f6b45', or scene-linear [red, green, blue] from 0 to 1`;
  if (issue.code === 'invalid_value' && typeof value === 'string' && issue.values.length > 1) {
    const names = issue.values.map(String);
    const like = suggestNames(value, names);
    const list = names.length > LONG_LIST && like.length ? '' : `. It takes: ${names.join(', ')}`;
    return `${where}: there is no '${value}'${like.length ? `; did you mean ${like.join(', ')}?` : ''}${list}`;
  }
  return `${where}: ${issue.message}`;
}

/** The first placeholder of a proposed call that still stands in its parameters, with where; null for none. */
export function placeholderIn(input: unknown, path = ''): string | null {
  if (typeof input === 'string') return PLACEHOLDER.test(input) ? `\`${path}\` is still ${input}` : null;
  if (!input || typeof input !== 'object') return null;
  for (const [k, v] of Object.entries(input)) {
    const hit = placeholderIn(v, path ? `${path}.${k}` : k);
    if (hit) return hit;
  }
  return null;
}
