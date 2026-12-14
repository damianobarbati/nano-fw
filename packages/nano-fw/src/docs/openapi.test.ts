import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApplicationErrorSchema, ValidationErrorSchema } from './errorSchemas.ts';
import { documentEndpoint, generateOpenapiDoc, OpenAPIRegistry } from './openapi.ts';

describe('OpenAPI generation', () => {
  it('moves the error catalog into a standalone tag without changing other models or routes', () => {
    const registry = new OpenAPIRegistry();
    const description = '| Code | HTTP status | Message |\n| --- | --- | --- |\n| UNAUTHORIZED | 401 | Sign in. |';

    registry.register('Errors', z.object({ code: z.string(), message: z.string() }).describe(description));
    registry.register('User', z.object({ id: z.number() }));
    documentEndpoint(registry, 'get', '/health', z.object({}), z.boolean(), { section: 'Health' });

    const document = generateOpenapiDoc(registry, new URL('../../../example/docs-assets', import.meta.url).pathname);
    expect(document.tags).toEqual([{ name: 'Errors', description }]);
    expect(document.components?.schemas).not.toHaveProperty('Errors');
    expect(document.components?.schemas?.User).toMatchObject({ properties: { id: { type: 'number' } } });
    expect(Object.keys(document.paths)).toEqual(['/health']);
    expect(document.paths['/health']?.get?.tags).toEqual(['Health']);
  });

  it('does not add an Errors section without a catalog', () => {
    const document = generateOpenapiDoc(
      new OpenAPIRegistry(),
      new URL('../../../example/docs-assets', import.meta.url).pathname,
    );

    expect(document.tags ?? []).toEqual([]);
  });

  it('references a registered schema from responses and array items regardless of registration order', () => {
    const registry = new OpenAPIRegistry();
    const error = z.object({ code: z.string() });

    documentEndpoint(registry, 'get', '/items', z.object({}), z.array(error), {
      responses: { 400: { description: 'Bad request', schema: error } },
    });

    registry.register('ApiError', error);

    const document = generateOpenapiDoc(registry, undefined);
    const ref = { $ref: '#/components/schemas/ApiError' };

    expect(document.paths['/items']?.get?.responses).toMatchObject({
      200: { content: { 'application/json': { schema: { type: 'array', items: ref } } } },
      400: { description: 'Bad request', content: { 'application/json': { schema: ref } } },
    });

    expect(document.components?.schemas?.ApiError).toMatchObject({ properties: { code: { type: 'string' } } });
  });

  it('reuses unnamed instances and keeps independently declared copies inline', () => {
    const registry = new OpenAPIRegistry();
    const item = z.object({ code: z.string() });
    const copy = z.object({ code: z.string() });

    registry.register('SharedSchema1', z.boolean());
    documentEndpoint(registry, 'get', '/item', z.object({}), item);
    documentEndpoint(registry, 'get', '/items', z.object({}), z.array(item));
    documentEndpoint(registry, 'get', '/copy', z.object({}), copy);

    const document = generateOpenapiDoc(registry, undefined);
    const ref = { $ref: '#/components/schemas/SharedSchema2' };
    const content = (schema: Record<string, unknown>) => ({ content: { 'application/json': { schema } } });

    expect(document.paths['/item']?.get?.responses?.[200]).toMatchObject(content(ref));
    expect(document.paths['/items']?.get?.responses?.[200]).toMatchObject(content({ type: 'array', items: ref }));

    expect(document.paths['/copy']?.get?.responses?.[200]).toMatchObject(
      content({ type: 'object', properties: { code: { type: 'string' } } }),
    );

    expect(Object.keys(document.components?.schemas ?? {}).sort()).toEqual(['SharedSchema1', 'SharedSchema2']);
    expect(document.components?.schemas?.SharedSchema1).not.toHaveProperty('x-scalar-ignore');
    expect(document.components?.schemas?.SharedSchema2).toMatchObject({ 'x-scalar-ignore': true });
    expect(JSON.stringify(generateOpenapiDoc(registry, undefined))).toEqual(JSON.stringify(document));
  });

  it('keeps framework error models internal while exposing a registered alias', () => {
    const registry = new OpenAPIRegistry();
    registry.register('RegisteredError', ApplicationErrorSchema);

    documentEndpoint(registry, 'get', '/items', z.object({}), z.boolean(), {
      responses: {
        400: { description: 'Invalid input', schema: ValidationErrorSchema },
        403: { description: 'Forbidden', schema: ApplicationErrorSchema },
      },
    });

    const document = generateOpenapiDoc(registry, undefined);
    expect(document.components?.schemas?.ErrorResponse).toMatchObject({ 'x-scalar-ignore': true });
    expect(document.components?.schemas?.ValidationError).toMatchObject({ 'x-scalar-ignore': true });

    expect(document.components?.schemas?.RegisteredError).toEqual({
      allOf: [{ $ref: '#/components/schemas/ErrorResponse' }],
    });

    expect(document.paths['/items']?.get?.responses?.[403]).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
    });
  });

  it('reuses the same request body projection without merging it with the complete request', () => {
    const registry = new OpenAPIRegistry();
    const request = z.object({ id: z.string(), label: z.string() });

    documentEndpoint(registry, 'post', '/items/:id', request, z.boolean());
    documentEndpoint(registry, 'post', '/copies/:id', request, z.boolean());
    documentEndpoint(registry, 'post', '/items', request, z.boolean());

    const document = generateOpenapiDoc(registry, undefined);
    const body = { content: { 'application/json': { schema: { $ref: '#/components/schemas/SharedSchema2' } } } };

    expect(document.paths['/items/{id}']?.post?.requestBody).toEqual(body);
    expect(document.paths['/copies/{id}']?.post?.requestBody).toEqual(body);
    expect(document.components?.schemas?.SharedSchema2).toMatchObject({ required: ['label'] });

    expect(document.paths['/items']?.post?.requestBody).toMatchObject({
      content: { 'application/json': { schema: { required: ['id', 'label'] } } },
    });
  });

  it('keeps input and output definitions for a shared named schema', () => {
    const registry = new OpenAPIRegistry();
    const item = z.object({ code: z.string().default('pending') }).meta({ id: 'StatusItem' });

    registry.register('StatusItemInput', z.number());
    documentEndpoint(registry, 'post', '/items', item, item);

    const document = generateOpenapiDoc(registry, undefined);
    expect(document.paths['/items']?.post).toMatchObject({
      requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/StatusItemInput2' } } } },
      responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/StatusItem' } } } } },
    });

    expect(document.components?.schemas?.StatusItem).toMatchObject({ required: ['code'] });
    expect(document.components?.schemas?.StatusItem).not.toHaveProperty('x-scalar-ignore');
    expect(document.components?.schemas?.StatusItemInput2).toMatchObject({ 'x-scalar-ignore': true });
    expect(document.components?.schemas?.StatusItemInput2).not.toHaveProperty('required');
    expect(document.components?.schemas?.StatusItemInput).toEqual({ type: 'number' });
  });

  it('resolves recursive references without rewriting examples', () => {
    const registry = new OpenAPIRegistry();
    const example = { $ref: '#/x-nano-fw-schema/root0' };

    const tree = z.object({
      get children() {
        return z.array(tree);
      },
      link: z.object({ $ref: z.string() }).meta({ example }),
    });

    documentEndpoint(registry, 'get', '/tree', z.object({}), tree);

    const document = generateOpenapiDoc(registry, undefined);
    const ref = { $ref: '#/components/schemas/SharedSchema1' };

    expect(document.paths['/tree']?.get?.responses?.[200]).toMatchObject({
      content: { 'application/json': { schema: ref } },
    });

    expect(document.components?.schemas?.SharedSchema1).toMatchObject({
      properties: { children: { type: 'array', items: ref }, link: { example } },
    });
  });

  it('concatenates trimmed Markdown files in filename order, including names with parentheses', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nano-fw-docs-'));

    try {
      fs.writeFileSync(path.join(directory, '02-(details).md'), '  Second section\n');
      fs.writeFileSync(path.join(directory, '01-intro.md'), '\nFirst section  ');
      fs.writeFileSync(path.join(directory, 'ignored.txt'), 'Not included');

      expect(generateOpenapiDoc(new OpenAPIRegistry(), directory).info.description).toEqual(
        'First section\nSecond section',
      );
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  });

  describe('documentEndpoint with error responses', () => {
    it('documents native metadata for parameters, named bodies and responses', () => {
      const registry = new OpenAPIRegistry();

      const requestSchema = z
        .object({
          id: z.number().meta({ param: { in: 'path', name: 'id', description: 'Item ID' }, example: 1 }),
          token: z.string().meta({ param: { in: 'header', name: 'x-token' } }),
          session: z.string().meta({ param: { in: 'cookie', name: 'session' } }),
          search: z
            .string()
            .optional()
            .meta({ param: { in: 'query', name: 'search' } }),
          name: z.string().meta({ example: 'Item' }),
        })
        .meta({ id: 'MetadataRequest' });

      const responseSchema = z.object({ name: z.string() }).meta({ id: 'MetadataResponse' });

      documentEndpoint(registry, 'post', '/items/:id', requestSchema, responseSchema);

      const document = generateOpenapiDoc(registry, new URL('../../../example/docs-assets', import.meta.url).pathname);
      expect(document.paths['/items/{id}']?.post).toMatchObject({
        parameters: expect.arrayContaining([
          expect.objectContaining({ in: 'path', name: 'id', required: true, description: 'Item ID' }),
          expect.objectContaining({ in: 'header', name: 'x-token' }),
          expect.objectContaining({ in: 'cookie', name: 'session' }),
          expect.objectContaining({ in: 'query', name: 'search', required: false }),
        ]),
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/MetadataRequest' } } } },
        responses: {
          200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/MetadataResponse' } } } },
        },
      });

      expect(document.components?.schemas?.MetadataRequest).toEqual({
        type: 'object',
        properties: { name: { type: 'string', example: 'Item' } },
        required: ['name'],
      });

      expect(document.components?.schemas?.MetadataResponse).toEqual({
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string' } },
        required: ['name'],
      });
    });

    it('registers only the success response by default', () => {
      const registry = new OpenAPIRegistry();

      documentEndpoint(registry, 'get', '/health', z.object({}), z.boolean());

      const route = registry.definitions.find((definition) => definition.type === 'route');
      expect(route?.type === 'route' && Object.keys(route.route.responses)).toEqual(['200']);
    });

    it('registers only 200 and explicitly configured responses in openapi', () => {
      const registry = new OpenAPIRegistry();
      const ReqSchema = z.object({ id: z.number() });
      const ResSchema = z.object({ name: z.string() });
      const Custom404Schema = z.object({ code: z.string() });

      documentEndpoint(registry, 'get', '/users/:id', ReqSchema, ResSchema, {
        section: 'Users',
        description: 'Get user by ID',
        responses: { 404: { description: 'User not found', schema: Custom404Schema } },
      });

      const document = generateOpenapiDoc(registry, new URL('../../../example/docs-assets', import.meta.url).pathname);
      const route = document.paths['/users/{id}']?.get;
      expect(Object.keys(route?.responses ?? {})).toEqual(['200', '404']);

      expect(route).toMatchObject({
        tags: ['Users'],
        responses: {
          404: {
            description: 'User not found',
            content: { 'application/json': { schema: { type: 'object', properties: { code: { type: 'string' } } } } },
          },
        },
      });
    });
  });
});
