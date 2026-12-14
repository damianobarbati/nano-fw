import { z } from 'zod';

export const UserRowSchema = z.object({
  id: z.number().meta({ example: 1 }),
  name: z.string().min(2).meta({ example: 'John Doe' }),
  email: z.email().meta({ example: 'john.doe@example.com' }),
  password_hash: z.string(),
});

export type UserRow = z.infer<typeof UserRowSchema>;

export const UserSchema = UserRowSchema.omit({ password_hash: true }).meta({ id: 'User' });
export type User = z.infer<typeof UserSchema>;

export const UserListSchema = z.array(UserSchema);
export type UserList = z.infer<typeof UserListSchema>;

export const UserCreateRequestSchema = UserRowSchema.pick({ name: true, email: true }).extend({
  password: z.string().min(1),
});

export type UserCreateRequest = z.infer<typeof UserCreateRequestSchema>;

export type AuthLoginRequest = Pick<UserCreateRequest, 'email' | 'password'>;

export const UserGetRequestSchema = z.object({ id: z.coerce.number().int().positive() });

export type UserGetRequest = z.infer<typeof UserGetRequestSchema>;

export const UserUpdateRequestSchema = UserGetRequestSchema.extend({
  name: UserRowSchema.shape.name,
  email: UserRowSchema.shape.email,
});

export type UserUpdateRequest = z.infer<typeof UserUpdateRequestSchema>;

export const UserListRequestSchema = z.object({
  search: z.string().optional().meta({ example: 'John' }),
  sort: z
    .array(z.tuple([z.enum(['id', 'name', 'email']), z.enum(['asc', 'desc'])]))
    .optional()
    .meta({ example: [['name', 'asc']] }),
  limit: z.number().int().nonnegative().optional().meta({ example: 10 }),
  offset: z.number().int().nonnegative().optional().meta({ example: 0 }),
});

export type UserListRequest = z.infer<typeof UserListRequestSchema>;

export const TimeStreamRequestSchema = z.object({
  locale: z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      try {
        const [locale] = Intl.getCanonicalLocales(value);
        return Boolean(locale);
      } catch {
        return false;
      }
    }, 'Enter a valid locale.')
    .meta({ param: { in: 'query', description: 'Locale for time formatting.', example: 'it-IT' } }),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .meta({ param: { in: 'query', description: 'Time zone for the clock.', example: 'Europe/Rome' } }),
});

const exampleDateTime = '14 dic 2026, 14:05:06';

export const TimeStreamResponseSchema = z
  .object({ dateTime: z.string().meta({ example: exampleDateTime }) })
  .meta({ example: { dateTime: exampleDateTime } });

export type TimeStreamResponse = z.infer<typeof TimeStreamResponseSchema>;
