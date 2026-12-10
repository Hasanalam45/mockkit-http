import { z } from 'zod';

export const UserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  firstName: z.string(),
  website: z.string().url(),
  age: z.number().int().min(18).max(65),
  isAdmin: z.boolean(),
  role: z.enum(['admin', 'member']),
  createdAt: z.date(),
  tags: z.array(z.string()).optional(),
  address: z.object({ city: z.string(), zipCode: z.string() }),
});

export const Product = z.object({
  id: z.number().int(),
  title: z.string(),
  price: z.number().positive(),
  status: z.literal('active'),
  sku: z.string().min(6).max(6),
});

// Has no `id` field — mockhttpkit injects UUID ids.
export const CategorySchema = z.object({
  label: z.string(),
});

// Ignored: not an object schema.
export const Status = z.enum(['a', 'b']);
export const notASchema = 42;
export default z.object({ ignored: z.string() });
