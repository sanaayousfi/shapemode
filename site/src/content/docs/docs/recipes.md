---
title: Recipes
description: Ready-made file systems, sandboxes and features to copy into your agent.
# The pages that follow in the sidebar do not exist yet.
next:
  link: /docs/core/
  label: Core API
---

shapemode is made of three bricks you can replace: the [file system](/docs/file-system/), the [code sandbox](/docs/sandbox/) and the [features](/docs/features/). Each has an interface, and writing your own takes a file.

A recipe is one of those files, written for a service you already use. You copy it into your project, set your credentials, and pass it to shapemode:

```ts
const shapeMode = new ShapeMode({ fileSystem: new S3FileSystem({ bucket: "tool-results" }) })
```

Each recipe is of one type, shown next to its name in the sidebar.

## Planned

None of them is written yet.

| Type        | Recipe                 | What it is for                                                   |
| ----------- | ---------------------- | ---------------------------------------------------------------- |
| File system | S3                     | Keep results in a bucket, with one ranged request per chunk.     |
| File system | Redis                  | Keep results for the time of a conversation, with an expiry.     |
| File system | Postgres               | Keep results next to the rest of your data.                      |
| File system | DynamoDB               | Keep results in a serverless stack.                              |
| Sandbox     | AWS Lambda             | Run scripts in a function, apart from your agent.                |
| Sandbox     | Google Cloud Functions | The same, on Google Cloud.                                       |
| Sandbox     | Cloudflare Workers     | Run scripts in an isolate, close to your users.                  |
| Feature     | DuckDB                 | Query the files with SQL.                                        |
| Feature     | HTTP requests          | Let a script call the addresses you allow.                       |
| Feature     | PDF text               | Read the text of a PDF a tool returned.                          |

## Until then

Write your own from the interface: each page has an example to start from.

- [File system](/docs/file-system/#write-your-own)
- [Code sandbox](/docs/sandbox/#write-your-own)
- [Features](/docs/features/#write-your-own)

To ask for a recipe, or to propose one, [open an issue](https://github.com/sanaayousfi/shapemode/issues).
