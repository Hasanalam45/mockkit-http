import { z } from 'zod';

export const UserSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string().email(),
  active: z.boolean(),
  joinedAt: z.date(),
  profile: z.object({
    bio: z.string(),
    website: z.string().url(),
  }),
  skills: z.array(z.string()),
});

export const PostSchema = z.object({
  id: z.number().int(),
  userId: z.number().int(),
  title: z.string(),
  published: z.boolean(),
  tags: z.array(z.string()),
  metadata: z.object({
    views: z.number().int(),
    featured: z.boolean(),
  }),
});
