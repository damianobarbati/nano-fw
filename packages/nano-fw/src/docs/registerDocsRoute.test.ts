import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type RawRouteOptions, route } from '../index.ts';
import { documentEndpoint, openapiRegistry } from './openapi.ts';
import { routeDocs, type ScalarOptions } from './registerDocsRoute.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(__dirname, '../../../example/docs-assets');

const getScalarConfig = (html: string) => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const configScript = scripts.find((script) => script.includes('const scalarConfig'));
  const sorterScript = scripts.find((script) => script.includes('Scalar.createApiReference'));
  if (!configScript || !sorterScript) throw new Error('Scalar configuration scripts were not rendered');

  let configuration: any = {};

  const document = { body: {}, createElement: () => ({ style: {} }), querySelector: () => null };

  class MutationObserver {
    disconnect() {}
    observe() {}
  }

  const Scalar = {
    createApiReference: (_selector: string, initialConfiguration: Record<string, unknown>) => {
      configuration = initialConfiguration;
      return { updateConfiguration: () => {} };
    },
  };

  new Function('window', 'document', 'MutationObserver', 'Scalar', `${configScript}\n${sorterScript}`)(
    { location: { href: 'http://localhost/docs' } },
    document,
    MutationObserver,
    Scalar,
  );

  return configuration;
};

let definitions: typeof openapiRegistry.definitions;

beforeEach(() => {
  definitions = [...openapiRegistry.definitions];
});

afterEach(() => {
  openapiRegistry.definitions.splice(0, openapiRegistry.definitions.length, ...definitions);
});

describe('routeDocs', () => {
  it('documents SSE routes without reading streams', async () => {
    const app = new Hono();
    let reads = 0;

    const options = {
      method: 'get',
      responseMode: 'raw',
      path: '/chat/listen',
      summary: 'Listen for live chat messages',
      meta: { section: 'Chat', visibility: 'public', description: 'Live messages.' },
      responses: { 200: { description: 'Event stream', content: { 'text/event-stream': { schema: z.string() } } } },
      handler: (_params, context) => {
        const stream = new ReadableStream(
          {
            pull(controller) {
              reads += 1;
              controller.enqueue(new TextEncoder().encode('event: ready\ndata: {}\n\n'));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        );

        const response = context.newResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        return response;
      },
    } satisfies RawRouteOptions<Record<string, never>>;

    route(app, options);
    routeDocs(app, '/docs');

    const streamResponse = await app.request('/chat/listen');
    const document = await (await app.request('/docs/openapi.json')).json();

    expect(reads).toEqual(0);

    expect(document.paths['/chat/listen'].get).toEqual({
      summary: options.summary,
      tags: ['Chat', 'public'],
      description: 'Live messages.',
      responses: {
        200: { description: 'Event stream', content: { 'text/event-stream': { schema: { type: 'string' } } } },
      },
    });

    expect(streamResponse.headers.get('Content-Type')).toEqual('text/event-stream');
    expect(await streamResponse.text()).toEqual('event: ready\ndata: {}\n\n');
    expect(reads).toEqual(1);
  });

  it('preserves custom statuses, media types, schema references and request parameters', async () => {
    const app = new Hono();
    const result = z.object({ name: z.string() }).meta({ id: 'CustomResult' });

    route(app, {
      responseMode: 'raw',
      handler: (_params, context) => {
        const response = context.body(null, 204);
        return response;
      },
      method: 'post',
      path: '/items/:id',
      requestSchema: z.object({
        id: z.string(),
        token: z.string().meta({ param: { in: 'header', name: 'x-token' } }),
        query: z
          .string()
          .optional()
          .meta({ param: { in: 'query' } }),
        name: z.string(),
      }),
      responses: {
        201: {
          description: 'Created',
          content: { 'application/json': { schema: result }, 'application/vnd.item+json': { schema: result } },
        },
        204: { description: 'No content' },
        400: { description: 'Invalid input', content: { 'text/plain': { schema: z.string() } } },
      },
    });

    routeDocs(app, '/docs');

    const document = await (await app.request('/docs/openapi.json')).json();
    const operation = document.paths['/items/{id}'].post;
    expect(operation.summary).toEqual('/items/:id');

    expect(operation.responses).toEqual({
      201: {
        description: 'Created',
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/CustomResult' } },
          'application/vnd.item+json': { schema: { $ref: '#/components/schemas/CustomResult' } },
        },
      },
      204: { description: 'No content' },
      400: { description: 'Invalid input', content: { 'text/plain': { schema: { type: 'string' } } } },
    });

    expect(operation.parameters).toEqual([
      { in: 'path', name: 'id', required: true, schema: { type: 'string' } },
      { in: 'header', name: 'x-token', required: true, schema: { type: 'string' } },
      { in: 'query', name: 'query', required: false, schema: { type: 'string' } },
    ]);

    expect(operation.requestBody.content['application/json'].schema).toMatchObject({
      properties: { name: { type: 'string' } },
      required: ['name'],
    });

    expect(document.components.schemas.CustomResult).toMatchObject({ properties: { name: { type: 'string' } } });
  });

  it('does not insert implicit responses and snapshots custom registrations at setup', async () => {
    const app = new Hono();

    route(app, {
      method: 'get',
      path: '/empty',
      responseMode: 'raw',
      responses: {},
      handler: () => {
        const response = new Response(null, { status: 204 });
        return response;
      },
    });

    routeDocs(app, '/docs');

    route(app, {
      method: 'get',
      path: '/later',
      responseMode: 'raw',
      responses: {},
      handler: () => {
        const response = new Response(null, { status: 204 });
        return response;
      },
    });

    const document = await (await app.request('/docs/openapi.json')).json();
    expect(document.paths['/empty'].get.responses).toEqual({});
    expect(document.paths).not.toHaveProperty('/later');
  });

  it('serves documentation when the assets directory is missing', async () => {
    const app = new Hono();

    routeDocs(app, '/docs', { docsAssets: path.join(docsDir, 'missing-directory') });

    const response = await app.request('/docs/openapi.json');
    expect(await response.json()).toMatchObject({ info: { description: '' } });
    expect((await app.request('/docs')).status).toEqual(200);
    expect((await app.request('/missing.svg')).status).toEqual(404);
  });

  it.each([
    { title: 'Partner API', htmlTitle: 'Partner API' },
    { title: 'R&D <Partner>', htmlTitle: 'R&amp;D &lt;Partner&gt;' },
  ])('uses $title for the documentation page and OpenAPI title', async ({ title, htmlTitle }) => {
    const app = new Hono();

    routeDocs(app, '/docs', { title });

    const html = await (await app.request('/docs')).text();
    const spec = await (await app.request('/docs/openapi.json')).json();

    expect(html).toContain(`<title>${htmlTitle}</title>`);
    expect(spec.info.title).toEqual(title);
  });

  it('passes Scalar settings through and overrides framework defaults', async () => {
    const app = new Hono();

    const scalarOptions = {
      sources: [
        { title: 'Partner API', url: '/partner.json' },
        { title: 'Public API', url: '/public.json' },
      ],
      theme: 'moon',
      forceDarkModeState: 'dark',
      hideDarkModeToggle: false,
      layout: 'classic',
      withDefaultFonts: false,
      favicon: '/custom-icon.svg',
      url: '/external-openapi.json',
      tagsSorter: 'alpha',
      operationsSorter: 'method',
      defaultHttpClient: { targetKey: 'js', clientKey: 'fetch' },
      title: 'Partner API',
      customCss: ':root { --scalar-font: Inter, sans-serif; }',
    } satisfies ScalarOptions;

    routeDocs(app, '/docs', { docsAssets: docsDir, scalarOptions, faviconUrl: '/logo.svg', tagOrder: ['Websites'] });

    const html = await (await app.request('/docs')).text();
    expect(getScalarConfig(html)).toMatchObject(scalarOptions);
  });

  it('safely preserves inline-script characters and replacement tokens in Scalar options', async () => {
    const app = new Hono();
    const customCss = ':root { --example: "</script><script>&<>\u2028\u2029 $& $` $\' $$ ` \\"; }\n/* next line */';

    routeDocs(app, '/docs', { docsAssets: docsDir, scalarOptions: { customCss } });

    const html = await (await app.request('/docs')).text();
    expect(html).not.toContain('</script><script>');
    expect(getScalarConfig(html).customCss).toEqual(customCss);
  });

  it.each([
    { depth: 'top-level', scalarOptions: { tagsSorter: () => 0 } },
    { depth: 'nested', scalarOptions: { sources: [{ url: '/spec.json', onSpecUpdate: () => {} }] } },
  ])('rejects $depth browser callbacks at registration', ({ scalarOptions }) => {
    const app = new Hono();
    expect(() =>
      routeDocs(app, '/docs', {
        docsAssets: docsDir,
        // @ts-expect-error Browser callbacks cannot be serialized to JSON.
        scalarOptions,
      }),
    ).toThrow('Scalar options must be JSON-compatible. Browser callbacks are not supported.');
  });

  it.each([
    { routePath: '/docs', specPath: '/docs/openapi.json' },
    { routePath: '/api/v1/documentation/', specPath: '/api/v1/documentation/openapi.json' },
    { routePath: '/', specPath: '/openapi.json' },
  ])('serves docs at $routePath and OpenAPI at $specPath', async ({ routePath, specPath }) => {
    const app = new Hono();

    documentEndpoint(openapiRegistry, 'get', '/test-route', z.object({}), z.object({ status: z.string() }));
    routeDocs(app, routePath, { docsAssets: docsDir });

    const specRes = await app.request(specPath);
    const spec = await specRes.json();

    expect(specRes.status).toEqual(200);
    expect(specRes.headers.get('content-type')).toContain('application/json');
    expect(spec).toMatchObject({ openapi: '3.0.0', info: { title: 'API Reference' } });
    expect(spec.paths).toHaveProperty('/test-route');

    const htmlRes = await app.request(routePath);
    const html = await htmlRes.text();

    expect(htmlRes.status).toEqual(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(getScalarConfig(html).url).toEqual(specPath);
    expect(getScalarConfig(html).customCss).not.toContain('.section-header-wrapper');
    expect(html).toContain('<title>API Reference</title>');
    expect(html).not.toContain('XYZ');
  });

  it('applies a synchronous OpenAPI document transformer without mutating the base document', async () => {
    const app = new Hono();

    documentEndpoint(openapiRegistry, 'get', '/test-route', z.object({}), z.boolean());

    routeDocs(app, '/docs', {
      docsAssets: docsDir,
      transformOpenapiDocument: ({ document, request }) => {
        if (!request.headers.has('x-hide-route')) return document;

        const { '/test-route': _removedPath, ...paths } = document.paths;
        return { ...document, paths };
      },
    });

    const filtered = await (await app.request('/docs/openapi.json', { headers: { 'x-hide-route': 'true' } })).json();
    const original = await (await app.request('/docs/openapi.json')).json();

    expect(filtered.paths).not.toHaveProperty('/test-route');
    expect(original.paths).toHaveProperty('/test-route');
  });

  it('applies an asynchronous OpenAPI document transformer based on request headers', async () => {
    const app = new Hono();

    routeDocs(app, '/docs', {
      docsAssets: docsDir,
      title: 'Example API',
      transformOpenapiDocument: async ({ document, request }) => ({
        ...document,
        info: { ...document.info, title: request.headers.get('x-api-title') ?? document.info.title },
      }),
    });

    const customSpec = await (
      await app.request('/docs/openapi.json', { headers: { 'x-api-title': 'Partner API' } })
    ).json();

    const defaultSpec = await (await app.request('/docs/openapi.json')).json();

    expect(customSpec.info.title).toEqual('Partner API');
    expect(defaultSpec.info.title).toEqual('Example API');
  });

  it('keeps the three-argument call valid and sorts tags alphabetically by default', async () => {
    const app = new Hono();

    routeDocs(app, '/docs', { docsAssets: docsDir });

    const htmlText = await (await app.request('/docs')).text();
    const scalarConfig = getScalarConfig(htmlText);
    expect(scalarConfig).toMatchObject({ theme: 'default', forceDarkModeState: 'light', hideDarkModeToggle: true });

    expect(['Errors', 'Websites', 'Authentication', 'Accounts'].sort(scalarConfig.tagsSorter)).toEqual([
      'Accounts',
      'Authentication',
      'Websites',
      'Errors',
    ]);

    expect(scalarConfig.operationsSorter).toEqual('alpha');
  });

  it.each([
    { options: {}, logo: '/logo.png', favicon: '/logo.png' },
    { options: { logoUrl: '/mark.svg' }, logo: '/mark.svg', favicon: '/mark.svg' },
    { options: { logoUrl: '/mark.svg', faviconUrl: '/icon.svg' }, logo: '/mark.svg', favicon: '/icon.svg' },
    { options: { faviconUrl: '/icon.svg' }, logo: '/logo.png', favicon: '/icon.svg' },
  ])('uses logo $logo and favicon $favicon for $options', async ({ options, logo, favicon }) => {
    const app = new Hono();

    routeDocs(app, '/docs', { ...options, docsAssets: docsDir });

    const html = await (await app.request('/docs')).text();
    expect(getScalarConfig(html).favicon).toEqual(favicon);
    expect(html).toContain(`const logoUrl = ${JSON.stringify(logo)};`);
  });

  it('safely serializes special characters in faviconUrl', async () => {
    const app = new Hono();
    const faviconUrl = '/favicon.svg?value="</script><script>&\u2028\u2029';

    routeDocs(app, '/docs', { docsAssets: docsDir, faviconUrl });

    const htmlText = await (await app.request('/docs')).text();
    const scalarConfig = getScalarConfig(htmlText);
    expect(scalarConfig.favicon).toEqual(faviconUrl);
    expect(htmlText).not.toContain(faviconUrl);
  });

  it('puts ordered tags first and sorts unlisted tags alphabetically', async () => {
    const app = new Hono();

    routeDocs(app, '/docs', { docsAssets: docsDir, tagOrder: ['Errors', 'Authentication', 'Accounts'] });

    const htmlText = await (await app.request('/docs')).text();
    const scalarConfig = getScalarConfig(htmlText);
    expect(['Websites', 'Errors', 'Accounts', 'Payments', 'Authentication'].sort(scalarConfig.tagsSorter)).toEqual([
      'Authentication',
      'Accounts',
      'Payments',
      'Websites',
      'Errors',
    ]);
  });
});
