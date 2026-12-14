import { z } from 'zod';

/** The requested Windows output level. Zero silences the endpoint, not just the LIKApcs app. */
export const volumeControlSchema = z.object({
  level: z.number().int().min(0).max(100),
});
export type VolumeControl = z.infer<typeof volumeControlSchema>;
