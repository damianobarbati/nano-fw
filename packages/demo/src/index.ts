import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { prettyJSON } from 'hono/pretty-json';
import { errorHandler, routeDocs } from 'nano-fw';
import { ERRORS } from './errors.ts';
import { router } from './routes.ts';

const app = new Hono();
app.use(prettyJSON({ space: 2, force: true }));
app.onError(errorHandler);

// 1. mount routes
app.route('/', router);

routeDocs(app, '/', {
  docsAssets: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs-assets'),
  errors: ERRORS,
  logoUrl: '/mark.svg',
  faviconUrl: '/logo.svg',
  tagOrder: ['Users', 'Private'],
  transformOpenapiDocument: ({ document, request }) => {
    const requestUrl = new URL(request.url);
    const referrer = URL.parse(request.headers.get('referer') ?? '');

    if (requestUrl.searchParams.has('private')) return document;

    if (referrer && referrer.origin === requestUrl.origin && referrer.searchParams.has('private')) return document;

    const paths = Object.fromEntries(
      Object.entries(document.paths).filter(([pathname]) => !pathname.startsWith('/private/')),
    );

    const publicDocument = { ...document, paths };
    return publicDocument;
  },
});

// 3. start the server
const server = serve({ fetch: app.fetch, port: 8080 }, () => console.log(`Serving at http://localhost:8080`));

export { app, server };
