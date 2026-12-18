# sing-box reF1nd documentation

Source for [ref1nd.github.io/sing-box-docs](https://ref1nd.github.io/sing-box-docs/).

## Local build

Initialize the `sing-box` submodule (used for `schema.json`) before building:

```bash
git submodule update --init sing-box
bun install --frozen-lockfile
bun run types:check
bun run build
bun run check:site
```

To build and verify against a local `sing-box` schema before the submodule commit is pushed:

```bash
export SING_BOX_SCHEMA=../sing-box/docs/schema.json
bun run types:check
bun run build
bun run check:site
```
