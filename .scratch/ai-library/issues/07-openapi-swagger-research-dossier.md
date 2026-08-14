# 07 - OpenAPI / Swagger research dossier

## Scope

This note answers the current-state questions for adding OpenAPI docs to this Node 22 / Express 4 / TypeScript ESM teaching repo.

## 1. `swagger-ui-express`

- Current version: `5.0.1` on npm.
- Weekly downloads: about `4,551,445` last week.
- Latest release date: `2024-05-31`.
- Maintenance signal: repo is not archived, but the last push was `2025-01-25`; that is active enough to be maintained, but not especially lively.
- Express support: README says `Express 4 or above` and the package peer dependency is `express: >=4.0.0 || >=5.0.0-beta`.
- ESM: no native ESM export. The published package is CommonJS only (`main: ./index.js`, no `type`, no `exports`). The README examples use `require(...)`, and the entry file starts with `require('express')`.
- Practical import in pure ESM/tsx: use a default/namespace import via CJS interop.

```ts
import swaggerUi from 'swagger-ui-express';
```

That is the syntax tsx/Node ESM will usually use for a CommonJS package; there is no documented native named export surface.

Evidence:

- npm metadata: version/downloads/release date from registry.
- README and package.json from the repo: [README](https://raw.githubusercontent.com/scottie1984/swagger-ui-express/be562e705d921117c7dc004e73b1ce622b8de9ca/README.md), [package.json](https://raw.githubusercontent.com/scottie1984/swagger-ui-express/be562e705d921117c7dc004e73b1ce622b8de9ca/package.json)
- Entry file shows CommonJS `require`: [index.js](https://raw.githubusercontent.com/scottie1984/swagger-ui-express/be562e705d921117c7dc004e73b1ce622b8de9ca/index.js)

## 2. `swagger-jsdoc`

- Current version: `6.3.0` on npm.
- Weekly downloads: about `2,053,602` last week.
- Latest release date: `2026-05-22`.
- Maintenance signal: repo is not archived, and `pushed_at` is `2026-08-11`, so this is actively maintained.
- Express support: not an Express middleware; it just generates a spec from source annotations. The README examples show JS route comments plus `swaggerJsdoc(options)`.
- ESM + tsx: package is CommonJS only (`main: index.js`, no `type`, no `exports`). It can be imported from ESM through CJS interop, but the docs and examples are CJS-first.
- Known problem shape: it depends on JSDoc/YAML comment parsing. That means route docs can drift from runtime behavior, and validation is only as good as the annotations you maintain. The package itself warns that it “tries to parse all docs to its best capabilities” and supports `failOnErrors` to force failures.

```ts
import swaggerJsdoc from 'swagger-jsdoc';
```

That should work under tsx as CJS interop, but the package does not present itself as native ESM.

Evidence:

- npm metadata: version/downloads/release date from registry.
- README and docs: [README](https://raw.githubusercontent.com/Surnet/swagger-jsdoc/04cbcb65cd95a25e42f16cb988eb87e247767414/README.md), [FIRST-STEPS](https://raw.githubusercontent.com/Surnet/swagger-jsdoc/04cbcb65cd95a25e42f16cb988eb87e247767414/docs/FIRST-STEPS.md)
- package.json: CJS-only layout from npm tarball metadata

## 3. Zero-dependency docs page

Yes. The simplest zero-runtime-dependency option is a static HTML page that loads Swagger UI from a CDN and points it at `/api/openapi.json`.

Minimal version:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>API docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.onload = () => {
        SwaggerUIBundle({
          url: '/api/openapi.json',
          dom_id: '#swagger-ui',
        });
      };
    </script>
  </body>
</html>
```

Tradeoff: the page itself has no npm dependency, but it now depends on the CDN and browser access to the remote assets. If you want offline docs, serve the assets locally instead.

Same idea works with Scalar or Redoc, but they also introduce a CDN/network dependency if you load them remotely.

## 4. TypeScript-first spec generation options

Realistic options for this repo:

- `@asteasolutions/zod-to-openapi`: good fit if you are willing to add Zod and describe request shapes as Zod schemas. It is the most direct “types/schemas to OpenAPI” path for an ESM TypeScript app. Dependency cost: medium.
- `zod-openapi`: same basic tradeoff, also Zod-based. Dependency cost: medium.
- `@hono/zod-openapi`: good library, but it is Hono-oriented, so it pushes you toward Hono-style route definitions rather than plain Express. For this repo that makes it a poor fit. Dependency cost: medium, but with framework mismatch.
- `TypeBox`: viable if you want JSON Schema-first validation plus OpenAPI generation, but it usually asks you to move validation to schema objects instead of handwritten checks. Dependency cost: medium.
- `typescript-json-schema`: can emit schema from TS types, but it is a build-time generator, not a great fit for routes whose runtime validation is still hand-written functions. Dependency cost: low to medium, but it adds a generation step.
- `tsoa`: strong OpenAPI story, but it is opinionated and usually wants controller/decorator-style routing. That is a larger restructuring than this repo probably wants. Dependency cost: high.

What is realistic for this Express 4 codebase right now:

1. Hand-written OpenAPI JSON/YAML.
2. Zod + `zod-to-openapi` if you are willing to centralize validation in schemas.
3. `typescript-json-schema` only if you want a generation step and can accept that it will not model all runtime behavior.

What is least realistic:

- `tsoa` and `@hono/zod-openapi` unless you want to reshape the app around their routing model.

## 5. OpenAPI 3.1 vs 3.0.3

In 2026, `3.1.x` is the better default when your toolchain supports it. The spec says 3.1 aligns with JSON Schema 2020-12, while 3.0.3 is the older compatibility line.

Swagger UI current releases support `3.1.2` now, so the old “Swagger UI cannot do 3.1” objection is outdated for current versions.

For a teaching repo, the practical reason to still choose `3.0.3` would be compatibility with older tooling or examples, not because it is better. If you are starting fresh and not tied to old generators, `3.1.0` or `3.1.1` is the cleaner default.

Evidence:

- OpenAPI spec: 3.1 docs say the version set is 3.1.*, patch versions do not change the feature set.
- Swagger UI compatibility table now includes 3.1.2.

## 6. Swagger vs OpenAPI naming

Current authoritative wording:

- `OpenAPI Specification` is the spec name.
- `OpenAPI Initiative` is the standards organization.
- `Swagger` is the legacy name and still a trademark for some SmartBear tools.

Use `OpenAPI` for the document/spec. Use `Swagger UI`, `swagger-jsdoc`, etc. for tool names where that is the package/project name.

## 7. Modeling one Express route with multiple operations

For `POST /api/tools/:tool` where `:tool` selects among 4 different request bodies, the idiomatic OpenAPI choice is usually one of these:

1. Split into 4 explicit paths if they are meaningfully different operations.
2. Keep one path and use `oneOf` for the request body with a discriminating field in the body, not only the path param.
3. Keep one path with a path-param enum and a `oneOf` body, but this is less discoverable and often harder for generators.

For tooling and human readers, explicit paths are usually the clearest. A single path with multiple body shapes is legal, but it tends to be awkward for codegen and examples because the operation identity is hidden behind a path param.

Real-world specs often use `oneOf` for request bodies, but they usually pair it with an actual discriminator property in the JSON body rather than relying only on the URL segment.

## 8. OpenAPI -> MCP / tool exposure

There is no single universal standard yet, but there is a clear ecosystem pattern: convert OpenAPI operations into MCP tools or proxy them through an MCP server.

Concrete current projects:

- `ivo-toby/mcp-openapi-server` - MIT, actively maintained, latest release `v1.16.1` on `2026-06-15`.
- `janwilmake/openapi-mcp-server` - MIT, active repo, no GitHub release shown in the latest API check.
- `harsha-iiiv/openapi-mcp-generator` - MIT, active repo, no GitHub release shown in the latest API check.
- `zaizaizhao/mcp-swagger-server` - MIT, active repo, latest release `mcp-swagger-server@1.6.0` on `2025-08-26`.
- `TykTechnologies/api-to-mcp` - MIT, active repo, latest release `v0.1.1` on `2025-06-27`.

So the practical answer is: yes, OpenAPI -> MCP is a real current pattern, but it is still tool-ecosystem glue, not a formal OpenAPI standard.

## Bottom line for this repo

If the goal is a teaching repo with simple scope, the cheapest credible path is:

1. Hand-write a small `openapi.json` or `openapi.yaml`.
2. Serve it as `/api/openapi.json`.
3. If you want UI, use a tiny static HTML page that loads Swagger UI from a CDN.

That avoids adding a generator dependency, avoids route annotation drift, and keeps the runtime surface small.
