import fs from 'node:fs';
import path from 'node:path';

import type {
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
  ResponseObject,
  SchemaObject,
} from 'openapi3-ts/oas30';

import * as z from 'zod/mini';
import type { $ZodType } from 'zod/v4/core';
import getPackage from '../getPackage.ts';
import type { HTTPMethod } from '../http/registerRoute.ts';
import { createSchemaConverter } from './schemaConverter.ts';

type Response = { description: string; schema: $ZodType };

type EndpointResponse = { description: string; content?: Record<string, { schema: $ZodType }> };

export type RawEndpointOptions = {
  method: HTTPMethod;
  path: string;
  summary?: string;
  requestSchema?: $ZodType;
  meta?: Pick<RouteMeta, 'section' | 'visibility' | 'description'>;
  responses: Record<string, EndpointResponse>;
};

export type RouteMeta = Partial<{
  section: string;
  visibility: 'public' | 'private';
  description: string;
  responseDescription: string;
  responses: Record<string, Response>;
}>;

type Route = {
  method: HTTPMethod;
  path: string;
  summary: string;
  request: $ZodType;
  tags: string[];
  description?: string;
  responses: Record<string, Response>;
};

type Definition =
  | { type: 'route'; route: Route }
  | { type: 'custom-route'; route: Omit<Route, 'responses'> & { responses: Record<string, EndpointResponse> } }
  | { type: 'schema'; name: string; schema: $ZodType }
  | { type: 'catalog'; description: string; schema: $ZodType };

export class OpenAPIRegistry {
  definitions: Definition[] = [];
  register(name: string, schema: $ZodType) {
    this.definitions.push({ type: 'schema', name, schema });
  }
}

export const openapiRegistry = new OpenAPIRegistry();
export const registerSchema = (name: string, schema: $ZodType) => openapiRegistry.register(name, schema);

export const documentRawEndpoint = ({
  method,
  path,
  summary,
  requestSchema,
  meta = {},
  responses,
}: RawEndpointOptions) => {
  openapiRegistry.definitions.push({
    type: 'custom-route',
    route: {
      method,
      path: path.replace(/:([^/]+)/g, '{$1}'),
      summary: summary ?? path,
      request: requestSchema ?? z.object({}),
      tags: [meta.section, meta.visibility].filter((tag): tag is string => Boolean(tag)),
      description: meta.description,
      responses,
    },
  });
};

export const documentEndpoint = (
  registry: OpenAPIRegistry,
  method: HTTPMethod,
  path: string,
  request: $ZodType,
  response: $ZodType,
  meta?: RouteMeta,
) => {
  registry.definitions.push({
    type: 'route',
    route: {
      method,
      path: path.replace(/:([^/]+)/g, '{$1}'),
      summary: path,
      request,
      description: meta?.description,
      tags: [meta?.section, meta?.visibility].filter((tag): tag is string => Boolean(tag)),
      responses: {
        200: { description: meta?.responseDescription ?? 'Successful response', schema: response },
        ...meta?.responses,
      },
    },
  });
};

const jsonContent = (schema: SchemaObject) => ({ 'application/json': { schema } });

export const generateOpenapiDoc = (
  registry: OpenAPIRegistry,
  folderPath: string | undefined,
  title?: string,
  metadata = getPackage(),
): OpenAPIObject => {
  const files =
    folderPath && fs.statSync(folderPath, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(folderPath) : [];

  const description = files
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => fs.readFileSync(path.join(folderPath ?? '', file), 'utf8').trim())
    .join('\n');

  const schemas: Record<string, SchemaObject | ReferenceObject> = Object.create(null);

  const document: OpenAPIObject = {
    openapi: '3.0.0',
    info: { title: title ?? `${metadata.name} API reference`, description, version: metadata.version },
    components: { schemas },
    paths: Object.create(null),
  };

  const { convert, register, finalize } = createSchemaConverter(schemas);
  const bodySchemas = new Map<$ZodType, Map<string, $ZodType>>();

  for (const entry of registry.definitions) {
    if (entry.type === 'catalog') {
      document.tags = [{ name: 'Errors', description: entry.description }];
      continue;
    }

    if (entry.type === 'schema') {
      if (entry.name === 'Errors' && z.globalRegistry.get(entry.schema)?.description) {
        document.tags = [{ name: 'Errors', description: z.globalRegistry.get(entry.schema)?.description }];
        continue;
      }

      register(entry.name, entry.schema);
      continue;
    }

    const { route } = entry;

    const operation: OperationObject = {
      summary: route.summary,
      tags: route.tags,
      description: route.description,
      responses: {},
    };

    const responses = operation.responses ?? {};

    operation.responses = responses;

    const registeredResponses: Record<string, Response | EndpointResponse> = route.responses;

    for (const [status, response] of Object.entries(registeredResponses)) {
      const documentedResponse: ResponseObject = { description: response.description };

      if ('schema' in response) {
        documentedResponse.content = jsonContent(convert(response.schema, 'output'));
      } else if (response.content) {
        documentedResponse.content = {};

        for (const [mediaType, media] of Object.entries(response.content)) {
          documentedResponse.content[mediaType] = { schema: convert(media.schema, 'output') };
        }
      }

      responses[status] = documentedResponse;
    }

    let request = route.request;

    if (request instanceof z.core.$ZodNullable) request = request._zod.def.innerType;

    const shape: Record<string, $ZodType> =
      request instanceof z.core.$ZodObject ? request._zod.def.shape : { body: request };

    const body: Record<string, $ZodType> = Object.create(null);
    const bodyFields: [string, string][] = [];

    for (const [field, item] of Object.entries(shape)) {
      const param = z.globalRegistry.get(item)?.param as Partial<ParameterObject> | undefined;
      const name = param?.name ?? field;
      let location: ParameterObject['in'] | 'body' = param?.in ?? (route.method === 'get' ? 'query' : 'body');

      if (!param?.in && route.path.includes(`{${name}}`)) location = 'path';

      if (location === 'body') {
        body[name] = item;
        bodyFields.push([field, name]);
        continue;
      }

      operation.parameters ??= [];

      operation.parameters.push({
        ...param,
        name,
        in: location,
        required: location === 'path' || item._zod.optin !== 'optional',
        schema: convert(item, 'input'),
      });
    }

    if (Object.keys(body).length) {
      const wholeBody =
        request instanceof z.core.$ZodObject && Object.keys(shape).every((key) => body[key] === shape[key]);

      let schema = request;

      if (!wholeBody) {
        const projections = bodySchemas.get(request) ?? new Map<string, $ZodType>();
        const key = JSON.stringify(bodyFields);

        schema = projections.get(key) ?? z.object(body);
        projections.set(key, schema);
        bodySchemas.set(request, projections);
      }

      operation.requestBody = { content: jsonContent(convert(schema, 'input', z.globalRegistry.get(request)?.id)) };
    }

    document.paths[route.path] ??= {};
    document.paths[route.path][route.method] = operation;
  }

  finalize();
  return document;
};
