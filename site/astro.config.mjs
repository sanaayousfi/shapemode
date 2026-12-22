// @ts-check
import starlight from "@astrojs/starlight"
import { defineConfig } from "astro/config"
import starlightLlmsTxt from "starlight-llms-txt"

const repository = "https://github.com/sanaayousfi/shapemode"

/**
 * A framework or a recipe with no page yet, for the sidebar: it is shown grayed out and can't be clicked.
 * A recipe says what it is (a file system, a sandbox, a feature) in a pill.
 *
 * @param {string} label
 * @param {string} [type]
 */
function soon(label, type) {
  return {
    label,
    link: `/docs/${label.toLowerCase().replaceAll(" ", "-")}/`,
    ...(type ? { badge: { text: type, variant: /** @type {const} */ ("default") } } : {}),
    attrs: { class: "sm-soon", "aria-disabled": "true", tabindex: "-1" },
  }
}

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
      social: [
        { icon: "npm", label: "npm", href: "https://www.npmjs.com/package/shapemode" },
        { icon: "github", label: "GitHub", href: repository },
      ],
      editLink: { baseUrl: `${repository}/edit/main/site/` },
      customCss: ["@fontsource-variable/geist", "@fontsource-variable/geist-mono", "./src/styles/custom.css"],
      components: { Hero: "./src/components/Hero.astro", PageTitle: "./src/components/PageTitle.astro" },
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
            { label: "Quick start", slug: "docs/quick-start" },
            { label: "Custom", slug: "docs/custom" },
            { label: "LangChain", slug: "docs/langchain" },
            { label: "Vercel AI SDK", slug: "docs/ai-sdk" },
            { label: "OpenAI SDK", slug: "docs/openai" },
            { label: "OpenAI Agents SDK", slug: "docs/openai-agents" },
            { label: "Anthropic SDK", slug: "docs/anthropic" },
            { label: "Claude Agent SDK", slug: "docs/claude-agent-sdk" },
            { label: "AWS Bedrock", slug: "docs/bedrock" },
            { label: "Bedrock Agents", slug: "docs/bedrock-agents" },
          ],
        },
        { label: "Configuration", slug: "docs/configuration" },
        {
          label: "Concepts",
          items: [
            { label: "JSON Schema", slug: "docs/json-schema" },
            { label: "Tool results", slug: "docs/tool-results" },
            { label: "Files", slug: "docs/files" },
            { label: "Threshold and ratio", slug: "docs/threshold-and-ratio" },
            { label: "File system", slug: "docs/file-system" },
            { label: "Code sandbox", slug: "docs/sandbox" },
            { label: "Features", slug: "docs/features" },
            { label: "jq", slug: "docs/jq" },
            { label: "Scopes", slug: "docs/scopes" },
            { label: "Security", slug: "docs/security" },
          ],
        },
        {
          label: "Recipes",
          items: [
            { label: "Overview", slug: "docs/recipes" },
            soon("S3", "File system"),
            soon("Redis", "File system"),
            soon("Postgres", "File system"),
            soon("DynamoDB", "File system"),
            soon("AWS Lambda", "Sandbox"),
            soon("Google Cloud Functions", "Sandbox"),
            soon("Cloudflare Workers", "Sandbox"),
            soon("DuckDB", "Feature"),
            soon("HTTP requests", "Feature"),
            soon("PDF text", "Feature"),
          ],
        },
        { label: "Core API", slug: "docs/core" },
        { label: "Other libraries", slug: "docs/other-libraries" },
        {
          label: "Project",
          items: [
            { label: "Benchmarks", slug: "docs/benchmarks" },
            { label: "Limitations and roadmap", slug: "docs/limitations" },
            { label: "Development", slug: "docs/development" },
          ],
        },
      ],
    }),
  ],
})
