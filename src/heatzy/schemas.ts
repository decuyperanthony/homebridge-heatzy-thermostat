import { z } from 'zod';

/** Response bodies of the Heatzy (Gizwits) cloud, validated before use. */

export const loginResponse = z.object({
  token: z.string().min(1),
  /** Unix time in seconds. */
  expire_at: z.number().optional(),
});

export const bindingsResponse = z.object({
  devices: z
    .array(
      z.object({
        did: z.string().min(1),
        dev_alias: z.string().nullish(),
        product_name: z.string().nullish(),
      }),
    )
    .default([]),
});

export const latestResponse = z.object({
  attr: z
    .object({
      /** A string such as "eco" on Pilote V2 and later; some firmwares answer a number. */
      mode: z.union([z.string(), z.number()]).nullish(),
      timer_switch: z.union([z.number(), z.boolean()]).nullish(),
    })
    .default({}),
});

export const errorResponse = z.object({
  error_code: z.number().optional(),
  error_message: z.string().optional(),
});
