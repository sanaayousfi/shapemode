import { defineCollection } from "astro:content"
import { z } from "astro/zod"
import { docsLoader } from "@astrojs/starlight/loaders"
import { docsSchema } from "@astrojs/starlight/schema"

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    // `subtitle` is a sentence shown under the title of a page.
    schema: docsSchema({ extend: z.object({ subtitle: z.string().optional() }) }),
  }),
}
