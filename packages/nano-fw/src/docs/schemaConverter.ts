import type { ReferenceObject, SchemaObject } from 'openapi3-ts/oas30';
import * as z from 'zod/mini';
import type { $ZodType, JSONSchema } from 'zod/v4/core';
import { ApplicationErrorSchema, ValidationErrorSchema } from './errorSchemas.ts';

type Schema = JSONSchema.BaseSchema;
type Direction = 'input' | 'output';
type Root = { names: Map<string, boolean>; targets: SchemaObject[] };
type Component = { name: string; visible: boolean };
type Definition = Root & { schema: Schema; uses: number; component?: Component; aliases: Component[] };

const registryUri = (id: string) => `#/x-nano-fw-schema/${id}`;
const sharedUri = `${registryUri('__shared')}#/definitions/`;
const pointerSegment = (name: string) => name.replaceAll('~', '~0').replaceAll('/', '~1');
const componentRef = (name: string) => ({ $ref: `#/components/schemas/${pointerSegment(name)}` });
const hasUserMetadata = (schema: $ZodType) => schema !== ApplicationErrorSchema && schema !== ValidationErrorSchema;

// Visit schema keywords only. Examples and defaults can contain arbitrary values, including $ref strings.
const mapSchema = (schema: Schema, visit: (schema: Schema) => Schema): Schema => {
  const result = { ...schema };

  for (const key of ['properties', 'patternProperties', 'dependentSchemas'] as const) {
    const fields = schema[key];

    if (fields) {
      result[key] = Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [name, typeof value === 'boolean' ? value : visit(value)]),
      );
    }
  }

  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = schema[key];
    if (branches) result[key] = branches.map(visit);
  }

  if (schema.prefixItems) {
    result.prefixItems = schema.prefixItems.map((item) => (typeof item === 'boolean' ? item : visit(item)));
  }

  for (const key of [
    'items',
    'additionalItems',
    'additionalProperties',
    'contains',
    'contentSchema',
    'propertyNames',
    'unevaluatedItems',
    'unevaluatedProperties',
    'if',
    'then',
    'else',
    'not',
  ] as const) {
    const value = schema[key];

    if (Array.isArray(value)) result.items = value.map((item) => (typeof item === 'boolean' ? item : visit(item)));
    else if (value && typeof value === 'object') Object.assign(result, { [key]: visit(value) });
  }

  return result;
};

const convertRoots = (roots: Map<$ZodType, Root>, io: Direction) => {
  const registry = z.registry<{ id: string }>();
  const metadata = z.registry<z.core.GlobalMeta>();
  const metadataIds = new Map<$ZodType, string>();
  const namesById = new Map<string, Component>();
  const rootsById = new Map<string, Root>();

  // Keep named definitions separate from Zod's generated schema0, schema1, and subsequent keys.
  metadata.get = (schema) => {
    const meta = z.globalRegistry.get(schema);
    const { id: name } = meta ?? {};
    if (!name) return meta;

    let id = metadataIds.get(schema);

    if (!id) {
      id = `named${metadataIds.size}`;
      metadataIds.set(schema, id);
      namesById.set(id, { name, visible: hasUserMetadata(schema) });
    }

    return { ...meta, id };
  };

  for (const [schema, root] of roots) {
    const id = `root${rootsById.size}`;

    registry.add(schema, { id });
    rootsById.set(id, root);
  }

  const { schemas } = z.toJSONSchema(registry, {
    metadata,
    target: 'openapi-3.0',
    io,
    uri: registryUri,
    reused: 'ref',
    override: ({ jsonSchema }) => {
      delete jsonSchema.param;
    },
  });

  const definitions = new Map<string, Definition>();

  for (const [id, root] of rootsById) {
    const schema = schemas[id];
    const ref = registryUri(id);
    if (schema.$id === ref) delete schema.$id;

    definitions.set(ref, { ...root, schema, uses: root.targets.length, aliases: [] });
  }

  const sharedSchemas = schemas.__shared;
  const shared = sharedSchemas && (sharedSchemas.definitions as Record<string, Schema> | undefined);

  for (const [id, schema] of Object.entries(shared ?? {})) {
    const component = namesById.get(id);

    definitions.set(`${sharedUri}${pointerSegment(id)}`, {
      names: component ? new Map([[component.name, component.visible]]) : new Map(),
      targets: [],
      schema,
      uses: 0,
      aliases: [],
    });
  }

  return definitions;
};

const countReferences = (definitions: Map<string, Definition>) => {
  const visited = new Set<Definition>();

  const visitDefinition = (definition: Definition) => {
    if (visited.has(definition)) return;

    visited.add(definition);

    const visit = (schema: Schema): Schema => {
      const target = schema.$ref && definitions.get(schema.$ref);

      if (target) {
        target.uses++;
        visitDefinition(target);
      }

      const result = mapSchema(schema, visit);
      return result;
    };

    visit(definition.schema);
  };

  for (const definition of definitions.values()) {
    if (definition.targets.length || definition.names.size) visitDefinition(definition);
  }
};

const writeDefinitions = (
  definitions: Map<string, Definition>,
  schemas: Record<string, SchemaObject | ReferenceObject>,
) => {
  const render = (schema: Schema): Schema => {
    const branches = schema.allOf ?? [];
    const [branch] = branches;

    if (branches.length === 1 && branch.$ref && definitions.has(branch.$ref) && Object.keys(schema).length === 1) {
      const result = render(branch);
      return result;
    }

    const result = mapSchema(schema, render);
    const target = result.$ref && definitions.get(result.$ref);
    if (!target) return result;

    const reference = target.component ? componentRef(target.component.name) : render(target.schema);

    delete result.$ref;

    if (Object.keys(result).length === 0) return reference;

    result.allOf = [reference, ...(result.allOf ?? [])];
    return result;
  };

  const writeComponent = ({ name, visible }: Component, schema: Schema) => {
    // Keep visibility on the component itself. OpenAPI 3.0 ignores keywords beside a bare reference.
    const { $ref, ...keywords } = schema;
    const model = $ref ? { ...keywords, allOf: [{ $ref }, ...(keywords.allOf ?? [])] } : keywords;

    if (!visible) model['x-scalar-ignore'] = true;

    schemas[name] = model as SchemaObject;
  };

  for (const definition of definitions.values()) {
    const component = definition.component;

    if (component) {
      const schema = render(definition.schema);

      writeComponent(component, schema);

      for (const alias of definition.aliases) {
        writeComponent(alias, componentRef(component.name));
      }
    }

    if (definition.targets.length === 0) continue;

    const schema = component ? componentRef(component.name) : render(definition.schema);

    for (const target of definition.targets) Object.assign(target, schema);
  }
};

export const createSchemaConverter = (schemas: Record<string, SchemaObject | ReferenceObject>) => {
  const roots = { input: new Map<$ZodType, Root>(), output: new Map<$ZodType, Root>() };

  const getRoot = (schema: $ZodType, io: Direction, name?: string) => {
    const root: Root = roots[io].get(schema) ?? { names: new Map<string, boolean>(), targets: [] };
    const { id: metadataName } = z.globalRegistry.get(schema) ?? {};
    if (metadataName && !root.names.has(metadataName)) root.names.set(metadataName, hasUserMetadata(schema));

    if (name && !root.names.has(name)) root.names.set(name, hasUserMetadata(schema));

    roots[io].set(schema, root);
    return root;
  };

  const convert = (schema: $ZodType, io: Direction, name?: string): SchemaObject => {
    const root = getRoot(schema, io, name);
    const target: SchemaObject = {};

    root.targets.push(target);
    return target;
  };

  const register = (name: string, schema: $ZodType) => {
    const root = getRoot(schema, 'output');
    root.names.set(name, true);
  };

  const finalize = () => {
    const groups = { output: convertRoots(roots.output, 'output'), input: convertRoots(roots.input, 'input') };
    const reserved = new Set<string>();
    const claimed = new Set<string>();

    for (const definitions of Object.values(groups)) {
      for (const definition of definitions.values()) {
        for (const name of definition.names.keys()) reserved.add(name);
      }
    }

    const claim = (name: string, visible: boolean, io: Direction): Component => {
      let candidate = name;

      if (claimed.has(candidate)) {
        const suffix = io === 'input' ? 'Input' : 'Output';

        candidate = `${name}${suffix}`;

        let index = 2;

        while (claimed.has(candidate) || reserved.has(candidate)) candidate = `${name}${suffix}${index++}`;
      }

      claimed.add(candidate);

      const component = { name: candidate, visible: visible && candidate === name };
      return component;
    };

    let index = 1;

    for (const io of ['output', 'input'] as const) {
      const definitions = groups[io];

      countReferences(definitions);

      for (const definition of definitions.values()) {
        const [primary, ...aliases] = definition.names;

        if (primary) {
          definition.component = claim(...primary, io);
          definition.aliases = aliases.map((alias) => claim(...alias, io));
        } else if (definition.uses > 1) {
          let candidate = `SharedSchema${index++}`;

          while (reserved.has(candidate)) candidate = `SharedSchema${index++}`;

          definition.component = claim(candidate, false, io);
        }
      }

      writeDefinitions(definitions, schemas);
    }
  };

  return { convert, register, finalize };
};
