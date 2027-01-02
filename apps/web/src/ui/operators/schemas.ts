import {
  FMODIFIER_PARAM_SCHEMAS,
  SET_KINDS,
  SOUND_GENERATORS,
  getConstraintTypeInfo,
  getModifierDef,
  SET_PROPS,
  isFModifierType,
  safeJsonSchema,
  type SceneDoc,
} from '@3d-editor/core';
import { registry } from '../../editor/editor';
import { unwrap, type JsonSchema } from '../SchemaForm';

/*
 * The parameters of operators as JSON schemas, for the forms made of them (docs/film-interface.md,
 * "Every operator by hand").
 */

const converted = new WeakMap<object, JsonSchema>();

/** A schema as JSON schema, converted once. */
export function jsonSchemaOf(schema: Parameters<typeof safeJsonSchema>[0]): JsonSchema {
  let json = converted.get(schema);
  if (!json) converted.set(schema, (json = safeJsonSchema(schema) as JsonSchema));
  return json;
}

/** The JSON schema of an operator's parameters; null when there is no such operator. */
export function paramSchema(id: string): JsonSchema | null {
  const def = registry.get(id);
  return def ? jsonSchemaOf(def.schema) : null;
}

/** The parameters an operator cannot do without. */
export function requiredParams(id: string): readonly string[] {
  return paramSchema(id)?.required ?? [];
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The parameters behind a free record ("its own parameters by name"), which depend on another value of
 * the form: a set's kind, a sound's generator, a modifier's type. Null: any names.
 */
export function recordSchema(
  op: string,
  key: string,
  values: Record<string, unknown>,
  doc?: SceneDoc,
): JsonSchema | null {
  if (key !== 'params') return null;
  if (op === 'set.create') {
    const kind = SET_KINDS[text(values.kind)];
    return kind ? jsonSchemaOf(kind.schema) : null;
  }
  if (op === 'set.prop' || op === 'set.dress') {
    const prop = SET_PROPS.get(text(values.model));
    return prop ? jsonSchemaOf(prop.schema) : null;
  }
  if (op === 'set.swap') {
    const prop = SET_PROPS.get(text(values.what));
    return prop ? jsonSchemaOf(prop.schema) : null;
  }
  if (op === 'sound.generate' || op === 'sound.place') {
    let id = text(values.generator);
    if (!id && doc && text(values.sound)) {
      const sound = doc.listSounds().find((x) => x.id === values.sound || x.name === values.sound);
      id = sound?.recipe?.generator ?? '';
    }
    const g = SOUND_GENERATORS.find((x) => x.id === id);
    return g ? jsonSchemaOf(g.params) : null;
  }
  if (op === 'object.modifier_add') {
    const m = getModifierDef(text(values.type));
    return m ? jsonSchemaOf(m.schema) : null;
  }
  if (op === 'object.constraint_add' || op === 'pose.constraint_add') {
    const c = getConstraintTypeInfo(text(values.type));
    return c ? jsonSchemaOf(c.schema) : null;
  }
  if (op === 'anim.fmodifier_add' && isFModifierType(values.type))
    return jsonSchemaOf(FMODIFIER_PARAM_SCHEMAS[values.type]);
  return null;
}

/** Whether a schema accepts words, alone, among other things or as a list of them. */
export function takesText(raw: JsonSchema | undefined): boolean {
  if (!raw) return false;
  const alt = raw.anyOf ?? raw.oneOf;
  if (alt) return alt.some(takesText);
  if (raw.enum || raw.const !== undefined) return false;
  if (raw.type === 'array') return !Array.isArray(raw.items) && !!raw.items && takesText(raw.items);
  return raw.type === 'string' || (Array.isArray(raw.type) && raw.type.includes('string'));
}

/** The list among a schema's alternatives ("a name, or a list of them"), else null. */
export function listOf(raw: JsonSchema): JsonSchema | null {
  const alt = raw.anyOf ?? raw.oneOf;
  if (alt) return alt.map(listOf).find((x) => x) ?? null;
  return unwrap(raw).type === 'array' ? raw : null;
}
