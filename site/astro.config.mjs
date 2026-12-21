// @ts-check
import starlight from "@astrojs/starlight"
import { defineConfig } from "astro/config"
import starlightLlmsTxt from "starlight-llms-txt"

const repository = "https://github.com/sanaayousfi/shapemode"

// https://astro.build/config
export default defineConfig({
  site: "https://shapemode.dev",
  integrations: [
    starlight({
      title: "shapemode",
      description: "Cut agent token costs by giving the model a schema of large tool results instead of the data.",
      // The "shapes" icon of Material Symbols (Apache 2.0), in ink for the light theme and in white for the dark one.
      logo: { light: "./src/assets/logo-light.svg", dark: "./src/assets/logo-dark.svg" },
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: repository }],
      editLink: { baseUrl: `${repository}/edit/main/site/` },
      customCss: ["@fontsource-variable/geist", "@fontsource-variable/geist-mono", "./src/styles/custom.css"],
      components: { Hero: "./src/components/Hero.astro" },
      // Flat code blocks, on the same surface as the cards of the site.
      expressiveCode: {
        themes: ["github-dark", "github-light"],
        styleOverrides: {
          borderRadius: "0.5rem",
          borderColor: "transparent",
          codeBackground: "var(--sm-surface)",
          frames: {
            frameBoxShadowCssValue: "none",
            editorTabBarBackground: "var(--sm-surface)",
            editorActiveTabBackground: "var(--sm-surface)",
            editorActiveTabIndicatorTopColor: "transparent",
            editorTabBarBorderBottomColor: "transparent",
            terminalBackground: "var(--sm-surface)",
            terminalTitlebarBackground: "var(--sm-surface)",
            terminalTitlebarBorderBottomColor: "transparent",
          },
        },
      },
      // Generates /llms.txt, /llms-full.txt and /llms-small.txt from the docs, for agents that read them.
      plugins: [starlightLlmsTxt()],
      sidebar: [
        { label: "Overview", link: "/" },
        {
          label: "Start here",
          items: [
            { label: "Introduction", slug: "docs/introduction" },
            { label: "Quick start", slug: "docs/quick-start" },
            { label: "Core API", slug: "docs/core" },
          ],
        },
        {
          label: "How it behaves",
          items: [
            { label: "Tool results and files", slug: "docs/tool-results" },
            { label: "When a result is left alone", slug: "docs/left-alone" },
          ],
        },
        {
          label: "Scripts",
          items: [
            { label: "Files", slug: "docs/files" },
            { label: "Filtering with jq", slug: "docs/jq" },
            { label: "Output and errors", slug: "docs/script-output" },
          ],
        },
        {
          label: "Configuration",
          items: [
            { label: "Options", slug: "docs/options" },
            { label: "File system", slug: "docs/file-system" },
            { label: "Sandbox", slug: "docs/sandbox" },
          ],
        },
        {
          label: "Project",
          items: [
            { label: "Benchmarks", slug: "docs/benchmarks" },
            { label: "Why not code mode?", slug: "docs/code-mode" },
            { label: "Limitations and roadmap", slug: "docs/limitations" },
            { label: "Development", slug: "docs/development" },
          ],
        },
      ],
    }),
  ],
})
