# Strict Rust and Effect TypeScript Template

Independent Rust and Effect TypeScript workspaces under `crates/` and `packages/`. No FFI or transport required.

Update the package names, repository URLs and lockfiles. New crates should inherit workspace lints. With rustup and [mise](https://mise.jdx.dev/) installed:

```sh
mise bootstrap --only tools,task
mise run check
```

## Optional Traits review

The Effect reviewer selects `rust-*` traits for Rust and the TypeScript catalog otherwise. Preview with `mise run review:traits -- --dry-run`. Live review sends whole selected files to the decision provider and may incur charges. Choose models in `traits.ts` and match their routes in the Varlock schemas.

For the macOS example, rename the project in both local schemas and Keychain tasks in `mise.toml`. In a trusted checkout:

```sh
mise run review:credentials:account
mise run review:credentials:token
mise run traits:proxy  # leave running

# In another terminal, use the printed session ID:
mise set --file mise.local.toml TRAITS_PROXY_SESSION=SESSION_ID
mise run review:traits
```

For MCP generation, store the additional key with `mise run traits:credentials:key` and start the proxy with `-- --with-generation`. Only attach trusted checkouts.

Require **check**, not **traits-review**. To run advisory PR review manually with Clef, set Actions variables `TRAITS_REVIEW_ENABLED=true` and `CLOUDFLARE_ACCOUNT_ID` and secret `CLOUDFLARE_API_TOKEN`. See [the workflow](.github/workflows/traits-review.yml).

## License

Template code and original documentation are [MIT-licensed](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the vendored traits and lint material; this repository does not relicense files without an upstream license.
