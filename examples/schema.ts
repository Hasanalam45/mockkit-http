/**
 * Example schema file for mockhttpkit.
 *   npx mockhttpkit start --schema ./examples/schema.ts
 *
 * Every exported z.object() becomes a REST resource:
 *   UserSchema -> /users, BlogPost -> /blog-posts, CategorySchema -> /categories
 */
import { z } from 'zod';

export const UserSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  email: z.string().email(),
  avatar: z.string().url(),
  role: z.enum(['admin', 'editor', 'viewer']),
  age: z.number().int().min(18).max(99).optional(),
  isActive: z.boolean(),
  createdAt: z.date(),
});

export const BlogPost = z.object({
  id: z.number().int(),
  title: z.string(),
  body: z.string(),
  authorId: z.string().uuid(),
  tags: z.array(z.string()),
  publishedAt: z.string().datetime().nullable(),
});

export const CategorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  slug: z.string(),
  color: z.string(),
});

// Non-object exports are ignored.
export const Role = z.enum(['admin', 'editor', 'viewer']);
