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

**`mise run review:traits` sends source to the configured decision provider (Cloudflare Clef by default) and can incur charges.** `mise run check` never invokes it.

The diff selects files, not lines. Local review compares the working tree with the common ancestor of `main` and `HEAD` and includes eligible untracked files. PR review compares the pinned head with its merge base. Both review whole files in excerpts of up to 200 lines. A new commit does not reset the comparison.

The reviewer selects `rust-*` traits for Rust under `crates/` and TypeScript traits for TypeScript source, tests and the reviewer itself. For the stock MCP `check_traits` tool, pass one language per request with explicit `traitNames`; omitting names applies the entire catalog to every selected file.

Before configuring local credentials, replace the project name in `.env.schema`, `tools/traits/.env.schema` and the Keychain tasks in `mise.toml` so your project uses separate accounts.

Preview selected files and assessment counts without credentials using `mise run review:traits -- --dry-run`. For local review with Clef on macOS, store the decision credentials once in a trusted checkout:

```sh
mise run review:credentials:account
mise run review:credentials:token
```

Run `mise run traits:proxy` in that checkout (the default jj workspace if using jj), approve access, and leave it running. In each consuming checkout, including the first, replace `SESSION_ID` with the printed ID:

```sh
mise set --file mise.local.toml TRAITS_PROXY_SESSION=SESSION_ID
mise run review:traits
```

For MCP with generation, also store the reference OpenAI key with `mise run traits:credentials:key`. Start `mise run traits:proxy:full` instead of `traits:proxy` and set its session ID. Use `mise run traits:connect` to connect OpenCode, or `mise run --raw --quiet traits:mcp` for another MCP client. Stop the proxy with Ctrl-C. Missing or stopped sessions fail rather than starting a new one. Update the untracked `mise.local.toml` and reconnect MCP after a restart.

The review-only proxy permits authorization-header substitution only on the configured account’s Clef POST. The full proxy also permits OpenAI’s Responses POST; both clients can use both billable routes in that session. Only attach trusted checkouts; a session ID does not isolate processes running as the same user.

### Change providers

`traits.ts` configures two independent Effect layers. Replace `layerDecisionModel` to change evaluation (Clef by default), or `layerLanguageModel` to change generation (OpenAI by default). A chat client alone does not implement the structured decision interface. The adapter must return class probabilities, not just a label; see the injected test provider in `test/traits-review.test.ts`. Keep both layers in the Traits configuration; only the decision layer runs in review.

For a new decision provider, update `tools/traits/.env.schema` and the adjacent `ci/.env.schema`, the Keychain tasks in `mise.toml` and the review step's credential names in `.github/workflows/traits-review.yml`. Restrict substitution to the exact provider route and authorization header. Generation uses only the root `.env.schema` and local Keychain task, never CI.

### Pull requests

Require **check**, not **traits-review**. Verification needs no model credentials. A live review can send whole changed files to the provider. Both preview and review reject plans over 50 files, 512 KiB of source or 2,000 trait assessments before inference. Split oversized changes rather than treating partial coverage as success.

1. To opt in with Clef, set Actions variables `TRAITS_REVIEW_ENABLED=true` and `CLOUDFLARE_ACCOUNT_ID`, plus a dedicated `CLOUDFLARE_API_TOKEN` Actions secret. Templates do not copy these settings. Without opt-in the job skips; missing credentials after opt-in are an error.
2. From **Actions → Traits review → Run workflow**, select `main` and enter an open PR number targeting `main`. Check the source before authorizing a fork review. The workflow prepares the reviewer and rules from the trusted base, reads pinned Git blobs without executing PR code and runs `mise run review:traits:ci` with a fresh proxy.
3. For automatic review, first [check the Actions event policy](https://gh.io/securely-using-pull_request_target) (public repositories block this trigger by default), then uncomment `pull_request_target` and its filters in the workflow. Keep the trusted checkout and same-repository guard. Draft and fork PRs remain manual; newer automatic runs cancel superseded ones.

The PR head receives a `traits-review` status. Exit 0 means no findings or no eligible files. Exit 1 means violations or inconclusive assessments: inspect the cited lines against the rule. Exit 2 or a setup failure means review was incomplete; fix the error and rerun. Findings are advisory, not proof of a defect.

## License

Template code and original documentation are [MIT-licensed](LICENSE). See [Third-party notices](THIRD_PARTY_NOTICES.md) for the vendored traits and lint material; this repository does not relicense files without an upstream license.
