---
title: Development
description: Install, lint, test and benchmark shapemode from its repository.
---

The code is on [GitHub](https://github.com/sanaayousfi/shapemode), under the MIT license.

```bash
pnpm install
```

```bash
pnpm lint
```

```bash
pnpm typecheck
```

## Unit tests

With coverage, which must stay at 100%. The commit hook runs this:

```bash
pnpm test:coverage
```

Unit tests alone:

```bash
pnpm test:unit
```

## Integration tests

They run a real agent with and without shapemode, check its answers, and print the time, the tokens and the cost of both:

```bash
pnpm test:integration
```

They need `ANTHROPIC_API_KEY`, in the environment or in a `.env` file, and are skipped without it. One run costs about $0.60 on the default model, `claude-opus-5-5`. Set `SHAPEMODE_TEST_MODEL` to use another one.

Unit and integration tests together:

```bash
pnpm test
```

## Benchmark

The benchmark behind the [Benchmarks](/docs/benchmarks/) page. It runs eleven cases with and without shapemode on Opus and Sonnet, and prints the tables. It needs the same key and costs about $3.50. `SHAPEMODE_BENCHMARK_MODELS` picks the models:

```bash
pnpm benchmark
```
