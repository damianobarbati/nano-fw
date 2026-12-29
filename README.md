# nano-fw

`nano-fw` (nano-sized framework) is a micro-framework powered by Hono, Zod, Knex, Vitest.  
It's pragmatic, ESM-first and TypeScript-first.

It provides:

- type-safe request and response validation
- automatic API docs generation with OpenAPI and Scalar from your Zod schemas
- typed repositories

Requires Node.js >=26.

## Usage

Use a Node.js ESM project with a name and version in `package.json`.

```sh
npm install nano-fw hono @hono/node-server zod
```

```ts
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { route } from 'nano-fw';
import { z } from 'zod';

const app = new Hono();

route(app, {
  method: 'get',
  path: '/hello/:name',
  requestSchema: z.object({ name: z.string() }),
  responseSchema: z.object({ message: z.string() }),
  handler: ({ name }) => ({ message: `Hello, ${name}!` }),
});

serve({ fetch: app.fetch, port: 8080 });
```

`curl http://localhost:8080/hello/Ada` returns `{"message":"Hello, Ada!"}`.

See the [API reference](https://github.com/damianobarbati/nano-fw/blob/main/docs/api.md) and [database example](https://github.com/damianobarbati/nano-fw/tree/main/packages/demo).

## Development

Use pnpm 12.31.0 from the repository root.

| Command           | Purpose                           |
| ----------------- | --------------------------------- |
| `pnpm install`    | Install workspace dependencies.   |
| `pnpm dev`        | Start development.                |
| `pnpm build`      | Build all packages.               |
| `pnpm lint`       | Apply safe fixes and check types. |
| `pnpm test`       | Run the test suites.              |
| `pnpm bump patch` | Increment the patch version.      |
| `pnpm bump minor` | Increment the minor version.      |
| `pnpm bump major` | Increment the major version.      |
| `pnpm release`    | Publish to npm in GitHub Actions. |

Run `pnpm build` before the first check. CI fails if lint changes tracked files.

Start a dedicated PostgreSQL instance for tests on port 5432.

```sh
docker run --rm -d --name nano-fw-test -p 5432:5432 -e POSTGRES_USER=user -e POSTGRES_PASSWORD=password -e POSTGRES_DB=nano-fw postgres:19-alpine
pnpm test
```

For the demo, run `pnpm -F demo db:migrate` and `pnpm -F demo db:seed` before `pnpm dev`. Open <http://localhost:8080>.

## Release

1. Start with a clean working tree. Run one `pnpm bump` command and check that the root and public package versions match.
2. Commit the changes and merge them into `main`.
3. On the merged commit, create and push the matching tag.

```sh
tag="v$(node -p 'JSON.parse(process.getBuiltinModule("fs").readFileSync("package.json")).version')"
git tag "$tag"
git push origin "$tag"
```

GitHub Actions runs `test`, checks the tag and runs `pnpm release`.
Set the repository secret `NPM_TOKEN` and set `NPM_PACKAGE_MANIFEST` to `packages/nano-fw/package.json`.
Set `PAGES_PATH` to `packages/website/dist` for the `pages` job on pushes to `main`.
