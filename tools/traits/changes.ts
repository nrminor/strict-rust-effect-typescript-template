import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, matchesGlob, relative, resolve, sep } from "node:path";
import { Array, Data, Effect, HashSet, Order } from "effect";

class InvalidArguments extends Data.TaggedError("InvalidArguments") {
  override get message() {
    return usage;
  }
}

class RepositoryNotFound extends Data.TaggedError("RepositoryNotFound")<{
  readonly cause: unknown;
}> {}

class RevisionReadFailed extends Data.TaggedError("RevisionReadFailed")<{
  readonly cause: unknown;
  readonly base: string;
}> {}

class SourceReadFailed extends Data.TaggedError("SourceReadFailed")<{
  readonly path: string;
  readonly cause: unknown;
}> {}

class NonRegularBlob extends Data.TaggedError("NonRegularBlob")<{ readonly path: string }> {}

class OutsideRepository extends Data.TaggedError("OutsideRepository")<{ readonly path: string }> {}

/** Accepted selection arguments for the local and pinned reviewers. */
export const usage = "Usage: review:traits [--dry-run] [--base <ref> [--commit <sha>] | --help]";

type Target = { readonly base: string; readonly commit?: string };

/** A repository-relative path and the source captured for this review. */
export type ReviewFile = { readonly path: string; readonly source: string };

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", [...args], { encoding: "utf8" });

/** Default to the working tree. Pinned review requires two full commit IDs. */
export const parseArgs = (args: ReadonlyArray<string>): Effect.Effect<Target, InvalidArguments> =>
  Effect.gen(function* () {
    if (Array.isReadonlyArrayEmpty(args)) {
      return { base: "main" };
    }

    const [flag, base, option, commit] = args;

    if (flag !== "--base" || !base) {
      return yield* new InvalidArguments();
    }

    if (args.length === 2) {
      return { base };
    }

    const sha = /^[a-f0-9]{40}$/;

    if (
      args.length !== 4 ||
      option !== "--commit" ||
      !commit ||
      !sha.test(base) ||
      !sha.test(commit)
    ) {
      return yield* new InvalidArguments();
    }

    return { base, commit };
  });

/** Resolve the checkout owning a directory, including nested workspaces. */
export const repositoryRoot = (directory: string) =>
  Effect.try({
    try: () => git("-C", directory, "rev-parse", "--show-toplevel").trim(),
    catch: (cause) => new RepositoryNotFound({ cause }),
  });

const typescriptPath =
  /^(?:tools\/traits|(?:(?:apps|packages)\/[^/]+\/)?(?:src|test))\/.*\.[cm]?tsx?$/;

const rustPath = /^crates\/[^/]+\/.*\.rs$/;

type Snapshot = { readonly root: string; readonly commit: string | undefined };

const readSource = (path: string, { root, commit }: Snapshot) =>
  Effect.gen(function* () {
    const failed = (cause: unknown) => new SourceReadFailed({ path, cause });

    if (commit !== undefined) {
      const entry = yield* Effect.try({
        try: () => git("-C", root, "--literal-pathspecs", "ls-tree", "-z", commit, "--", path),
        catch: failed,
      });

      if (!/^100(?:644|755) blob /.test(entry)) {
        return yield* new NonRegularBlob({ path });
      }

      const source = yield* Effect.try({
        try: () => git("-C", root, "cat-file", "blob", `${commit}:${path}`),
        catch: failed,
      });

      return { path, source };
    } else {
      const actual = yield* Effect.try({
        try: () => realpathSync(resolve(root, path)),
        catch: failed,
      });

      const withinRoot = relative(root, actual);

      if (withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
        return yield* new OutsideRepository({ path });
      }

      const source = yield* Effect.try({ try: () => readFileSync(actual, "utf8"), catch: failed });

      return { path, source };
    }
  });

type Selection = {
  readonly directory: string;
  readonly excludes: ReadonlyArray<string>;
  readonly excludeGitignored: boolean;
};

/** Read eligible changed files. Pinned reviews never read source from the working tree. */
export const changedFiles = (
  input: Target,
  { directory, excludes, excludeGitignored }: Selection,
) =>
  Effect.gen(function* () {
    const root = yield* Effect.try({
      try: () => realpathSync(directory),
      catch: (cause) => new RepositoryNotFound({ cause }),
    });

    const paths = yield* Effect.try({
      try: () => {
        const revision = input.commit ?? "HEAD";
        const mergeBase = git("-C", root, "merge-base", "--", input.base, revision).trim();
        const target = input.commit === undefined ? [] : [input.commit];

        const changed = git(
          "-C",
          root,
          "diff",
          "--no-ext-diff",
          "--no-renames",
          "--diff-filter=ACMT",
          "--name-only",
          "-z",
          mergeBase,
          ...target,
          "--",
        );

        const ignoreArgs = excludeGitignored ? ["--exclude-standard"] : [];

        const untracked =
          input.commit === undefined
            ? git("-C", root, "ls-files", "--others", ...ignoreArgs, "-z")
            : "";

        return HashSet.fromIterable([...changed.split("\0"), ...untracked.split("\0")]);
      },
      catch: (cause) => new RevisionReadFailed({ base: input.base, cause }),
    });

    const eligible = Array.filter(
      paths,
      (path) => typescriptPath.test(path) || rustPath.test(path),
    );

    const selected = Array.filter(eligible, (path) => {
      const absolute = resolve(root, path);

      return !excludes.some((pattern) =>
        matchesGlob(absolute, isAbsolute(pattern) ? pattern : resolve(root, pattern)),
      );
    });

    const ordered = Array.sort(selected, Order.String);

    const snapshot = { root, commit: input.commit };

    return yield* Effect.forEach(ordered, (path) => readSource(path, snapshot));
  });
