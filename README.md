# Strict Rust and Effect TypeScript Template

The Cargo workspace under `crates/` and the pnpm workspace under `packages/` and `apps/` build independently. `crates/greeting` and `packages/core` each greet a named recipient. Neither calls the other. There is no assumed FFI or transport.

## Start a project

With Rust installed through rustup, build and test the Rust workspace without Node, pnpm or mise:

```sh
cargo build --locked --workspace
cargo test --locked --workspace
```

In a new repository, update the package names and repository URLs in the manifests, then refresh the lockfiles for any renamed packages. Keep crates and packages unpublished unless you intend to distribute them. New crates under `crates/` should inherit `[lints]` with `workspace = true` as `crates/greeting` does.

The integration tests in `crates/greeting/tests/greet.rs` pair examples with a property: removing the greeting from the output recovers the original nonempty name. `proptest` is a dev dependency. Keep failing seeds that reproduce a bug under version control.

## Development checks

With [mise](https://mise.jdx.dev/) installed, run:

```sh
mise bootstrap --only tools,task
mise run check
```

`mise run check:rust` checks formatting, then runs Clippy, `deslop-please`, Nextest, doctests and documentation checks with all features and again without defaults. It finishes with a locked build. The pinned `deslop-please` release provides binaries for Apple Silicon and Linux x86-64 and ARM64. `mise run mbx:tui` shows Mr. Boxington’s build activity.

`mise run check:typescript` checks and builds the TypeScript workspace. `mise run build` and `mise run test` cover both workspaces.

The full offline check also runs ShellCheck, shfmt and the TypeScript checks. It requires no model credentials. Use `mise run fmt` to format the project. `mise bootstrap --only repos` optionally checks out the read-only Effect references.

Run `mise run bacon:check` for Bacon’s compile watcher, `mise run bacon:build` for builds or `mise run bacon:nextest` for Nextest. Lines start unwrapped; `w` toggles wrapping, `c` selects Clippy, and `t` selects Nextest. The `full-check` job runs only `check`, never model review.

## Traits review

**`mise run review:traits` sends source to Cloudflare Clef and can incur charges.** `mise run check` never invokes it.

The diff selects files, not lines. Local review compares the working tree with the common ancestor of `main` and `HEAD` and includes eligible untracked files. PR review compares the pinned head with its merge base. Both review whole files in excerpts of up to 200 lines. A new commit does not reset the comparison.

The reviewer selects `rust-*` traits for Rust under `crates/` and TypeScript traits for TypeScript source, tests and the reviewer itself. For the stock MCP `check_traits` tool, pass one language per request with explicit `traitNames`; omitting names applies the entire catalog to every selected file.

Before configuring local credentials, replace the project name in `.env.schema`, `tools/traits/.env.schema` and the Keychain tasks in `mise.toml` so your project uses separate accounts.

Local review and Traits MCP share a single explicit Varlock proxy session. On macOS, set up the project’s Keychain entries once in a trusted checkout:

```sh
mise run review:credentials:account
mise run review:credentials:token
mise run traits:credentials:key
```

Run `mise run traits:proxy` in that checkout (the default jj workspace if using jj), approve access, and leave it running. In each consuming checkout, including the first, replace `SESSION_ID` with the printed ID:

```sh
mise set --file mise.local.toml TRAITS_PROXY_SESSION=SESSION_ID
mise run review:traits
```

Use `mise run traits:connect` to connect OpenCode, or `mise run --raw --quiet traits:mcp` for another MCP client. Stop the proxy with Ctrl-C. Missing or stopped sessions fail rather than starting a new one. Update the untracked `mise.local.toml` and reconnect MCP after a restart.

The proxy permits authorization-header substitution only on the configured account’s Clef POST and OpenAI’s Responses POST. Both clients can use both billable routes. Only attach trusted checkouts; a session ID does not isolate processes running as the same user.

GitHub CI runs the offline checks without credentials. The separate **Traits review** workflow uses trusted base code to review pinned PR source. To enable model review in a generated repository, set the Actions variable `CLOUDFLARE_ACCOUNT_ID` and Actions secret `CLOUDFLARE_API_TOKEN`. These settings are not copied when using a template. Until they are configured, disable the Traits review workflow in GitHub Actions or expect its credential check to fail; offline CI still runs.

**Require the `check` CI job, not `traits-review`.** The reviewer exits `0` for no findings (including no eligible files), `1` for violations or inconclusive assessments, and `2` when it cannot complete the review. Both nonzero outcomes turn the separate PR status red. Inspect the log to distinguish findings from a failed review. GitHub does not copy branch rules to repositories created from a template.

Check the reported file and line range against the rule before changing code. A finding is advice, not proof of a defect.

## License

Template code and original documentation are [MIT-licensed](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the vendored traits and lint material; this repository does not relicense files without an upstream license.
