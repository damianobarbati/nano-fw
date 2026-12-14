import { setInterval } from 'node:timers/promises';
import { Hono, type MiddlewareHandler } from 'hono';
import { streamSSE } from 'hono/streaming';
import { route } from 'nano-fw';
import { z } from 'zod';
import { UNAUTHORIZED } from './errors.ts';
import { UserRepository } from './repositories.ts';

import {
  TimeStreamRequestSchema,
  type TimeStreamResponse,
  TimeStreamResponseSchema,
  UserCreateRequestSchema,
  UserGetRequestSchema,
  UserListRequestSchema,
  UserListSchema,
  UserSchema,
  UserUpdateRequestSchema,
} from './schemas.ts';

import { UserService } from './services.ts';

const loggerMiddleware: MiddlewareHandler = async (c, next) => {
  console.log(`[${c.req.method}] ${c.req.url}`);
  await next();
};

const authMiddleware: MiddlewareHandler = async (c, next) => {
  const token = c.req.header('Authorization');
  if (!token) throw UNAUTHORIZED;
  await next();
};

export const router = new Hono();

route(router, {
  method: 'post',
  path: '/user',
  requestSchema: UserCreateRequestSchema,
  responseSchema: UserSchema,
  meta: { section: 'Users', description: 'Create user.' },
  middlewares: [loggerMiddleware],
  handler: (params) => UserService.create(params),
});

route(router, {
  method: 'get',
  path: '/user/:id',
  requestSchema: UserGetRequestSchema,
  responseSchema: UserSchema,
  meta: { section: 'Users', description: 'Get user by ID.' },
  middlewares: [loggerMiddleware],
  handler: (params) => UserRepository.get(params.id),
});

route(router, {
  method: 'put',
  path: '/user/:id',
  requestSchema: UserUpdateRequestSchema,
  responseSchema: UserSchema,
  meta: { section: 'Users', description: 'Update user name and email.' },
  middlewares: [loggerMiddleware],
  handler: async ({ id, ...input }) => {
    const user = await UserRepository.update(id, input);
    return user;
  },
});

route(router, {
  method: 'delete',
  path: '/user/:id',
  requestSchema: UserGetRequestSchema,
  responseSchema: z.boolean(),
  meta: { section: 'Users', description: 'Delete the user.' },
  middlewares: [loggerMiddleware],
  handler: async ({ id }) => {
    const removed = await UserRepository.remove(id);
    return removed;
  },
});

route(router, {
  method: 'post',
  path: '/user/list',
  requestSchema: UserListRequestSchema,
  responseSchema: UserListSchema,
  meta: { section: 'Users', description: 'List users.' },
  middlewares: [loggerMiddleware],
  handler: (params) => UserService.list(params),
});

route(router, {
  method: 'get',
  path: '/time/stream',
  responseMode: 'raw',
  meta: {
    section: 'Streaming',
    description: 'Sends the formatted date and time every second until the client disconnects.',
  },
  requestSchema: TimeStreamRequestSchema,
  responses: {
    200: {
      description: 'Each message contains a JSON object with the formatted date and time.',
      content: { 'text/event-stream': { schema: TimeStreamResponseSchema } },
    },
  },
  handler: ({ locale, timeZone }, context) => {
    const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium', timeZone });

    const response = streamSSE(context, async (stream) => {
      for await (const _tick of setInterval(1000)) {
        if (stream.aborted) break;

        const payload: TimeStreamResponse = { dateTime: formatter.format(new Date()) };
        const data = JSON.stringify(payload);

        await stream.writeSSE({ data });
      }
    });

    return response;
  },
});

// POST /private
route(router, {
  method: 'post',
  path: '/private/xyz',
  responseSchema: z.string(),
  meta: { section: 'Private', description: 'Authenticated endpoint.' },
  middlewares: [loggerMiddleware, authMiddleware],
  handler: () => 'welcome!',
});

route(router, {
  method: 'get',
  path: '/xyz',
  responseSchema: z.string(),
  meta: { description: 'A non-tagged endpoint.' },
  handler: () => 'welcome!',
});
