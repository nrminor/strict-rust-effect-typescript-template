import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, matchesGlob, posix, relative, resolve, sep } from "node:path";
import { Array, Context, Data, Effect, Filter, HashSet, Match, Option } from "effect";
import { Trait } from "traits";
import { Source, SourceLocation } from "traits/Source";
import * as TraitEvaluation from "traits/TraitEvaluation";
import { traitIgnores } from "traits/traitIgnores";

export class ReviewInputError extends Data.TaggedError("ReviewInputError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type Target = { readonly base: string; readonly commit?: string };

export type ReviewFile = { readonly path: string; readonly source: string };

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", [...args], { encoding: "utf8" });

export const parseArgs = (args: ReadonlyArray<string>): Target | "help" => {
  if (Array.isReadonlyArrayEmpty(args)) return { base: "main" };

  if (args.length === 1 && args[0] === "--help") return "help";

  if (args.length === 2 && args[0] === "--base" && args[1]) return { base: args[1] };

  if (
    args.length === 4 &&
    args[0] === "--base" &&
    args[1] &&
    args[2] === "--commit" &&
    args[3] &&
    /^[a-f0-9]{40}$/.test(args[1]) &&
    /^[a-f0-9]{40}$/.test(args[3])
  )
    return { base: args[1], commit: args[3] };
  throw new ReviewInputError({
    message: "Usage: review:traits [--dry-run] [--base <ref> [--commit <sha>] | --help]",
  });
};

export const repositoryRoot = (directory: string) =>
  Effect.try({
    try: () => git("-C", directory, "rev-parse", "--show-toplevel").trim(),
    catch: (cause) => new ReviewInputError({ message: "Could not find repository root.", cause }),
  });

const typescriptPath =
  /^(?:tools\/traits|(?:(?:apps|packages)\/[^/]+\/)?(?:src|test))\/.*\.[cm]?tsx?$/;

const rustPath = /^crates\/[^/]+\/.*\.rs$/;

export const changedFiles = (
  input: Target,
  excludes: ReadonlyArray<string>,
  excludeGitignored = true,
  rootOverride?: string,
) =>
  Effect.try({
    try: () => {
      const root =
        rootOverride === undefined
          ? git("rev-parse", "--show-toplevel").trim()
          : realpathSync(rootOverride);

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

      const paths = new Set([...changed.split("\0"), ...untracked.split("\0")]);

      return [...paths]
        .sort((a, b) => a.localeCompare(b))
        .flatMap((path) => {
          if (!typescriptPath.test(path) && !rustPath.test(path)) return [];
          const absolute = resolve(root, path);

          if (
            excludes.some((pattern) =>
              matchesGlob(absolute, isAbsolute(pattern) ? pattern : resolve(root, pattern)),
            )
          )
            return [];

          if (input.commit !== undefined) {
            const entry = git(
              "-C",
              root,
              "--literal-pathspecs",
              "ls-tree",
              "-z",
              input.commit,
              "--",
              path,
            );

            if (!/^100(?:644|755) blob /.test(entry))
              throw new ReviewInputError({ message: `Not a regular file: ${path}` });

            return [
              { path, source: git("-C", root, "cat-file", "blob", `${input.commit}:${path}`) },
            ];
          }

          const actual = realpathSync(absolute);
          const withinRoot = relative(root, actual);

          if (withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot))
            throw new ReviewInputError({
              message: `Review path resolves outside the repository: ${path}`,
            });

          return [{ path, source: readFileSync(actual, "utf8") }];
        });
    },
    catch: (cause) =>
      new ReviewInputError({
        message: "Could not read changed files; check the base ref and selected files.",
        cause,
      }),
  });

export const loadTraits = (root: string) =>
  Effect.gen(function* () {
    const dir = resolve(root, ".agents/traits");

    const paths = yield* Effect.try({
      try: () =>
        readdirSync(dir)
          .filter((name) => name.endsWith(".md"))
          .sort(),
      catch: (cause) =>
        new ReviewInputError({ message: "Could not list trait definitions.", cause }),
    });

    const traits = yield* Effect.forEach(paths, (name) =>
      Effect.gen(function* () {
        const path = resolve(dir, name);

        const text = yield* Effect.try({
          try: () => readFileSync(path, "utf8"),
          catch: (cause) => new ReviewInputError({ message: `Could not read ${path}`, cause }),
        });

        const trait = yield* Trait.parse(text, path);

        if (`${trait.name}.md` !== name)
          return yield* new ReviewInputError({
            message: `Trait name does not match filename: ${path}`,
          });

        return trait;
      }),
    );

    if (
      HashSet.size(HashSet.fromIterable(Array.map(traits, (trait) => trait.name))) !== traits.length
    )
      return yield* new ReviewInputError({ message: "Duplicate trait names." });

    return traits;
  });

export const chunks = (file: ReviewFile) => {
  const lines = file.source.split("\n");

  return globalThis.Array.from({ length: Math.ceil(lines.length / 200) }, (_, index) => {
    const startLine = index * 200 + 1;
    const text = lines.slice(index * 200, index * 200 + 200).join("\n");

    const location = SourceLocation.cases.File.make({
      path: file.path,
      startLine,
    });

    return Source.make({ text, location });
  });
};

const isRustTrait = Filter.fromPredicate((trait: Trait.Trait) => trait.name.startsWith("rust-"));

const sourceOnlyTraits = HashSet.fromIterable([
  "bound-and-filter-retries",
  "bound-runtime-io-concurrency",
  "capture-unexpected-recovered-errors",
  "classify-http-status-before-decoding",
  "guard-writes-against-stale-reads",
  "inline-redundant-abstractions",
  "keep-effect-services-deep",
  "keep-external-work-outside-transactions",
  "share-caches-across-calls",
]);

type FileRole = "Source" | "Test" | "Rust";

export const FileClassifier = Context.Service<(path: string) => FileRole>("traits/FileClassifier");

export const classifyPath = FileClassifier.of((path) => {
  if (rustPath.test(path)) return "Rust";

  const filename = posix.basename(path);
  const inTestDirectory = posix.dirname(path).split("/").includes("test");

  return inTestDirectory || filename.includes(".test.") || filename.includes(".spec.")
    ? "Test"
    : "Source";
});

export const selectTraits = (file: ReviewFile, traits: ReadonlyArray<Trait.Trait>) =>
  Effect.gen(function* () {
    const ignored = traitIgnores(file.source);
    const rejected = Array.findFirst(traits, (trait) => ignored.has(trait.name));

    if (Option.isSome(rejected))
      return yield* new ReviewInputError({
        message: `Unapproved traits-ignore-file directive for ${rejected.value.name} in ${file.path}; exception approval is required.`,
      });

    const classify = yield* FileClassifier;
    const role = classify(file.path);
    const [rust, typescript] = Array.partition(traits, isRustTrait);

    const active = Match.value(role).pipe(
      Match.when("Rust", () => rust),
      Match.when("Source", () =>
        Array.filter(typescript, (trait) => trait.name !== "test-observable-behavior"),
      ),
      Match.when("Test", () =>
        Array.filter(typescript, (trait) => !HashSet.has(sourceOnlyTraits, trait.name)),
      ),
      Match.exhaustive,
    );

    if (Array.isReadonlyArrayEmpty(active))
      return yield* new ReviewInputError({ message: `No applicable traits for ${file.path}.` });

    return active;
  });

export const planReview = (files: ReadonlyArray<ReviewFile>, traits: ReadonlyArray<Trait.Trait>) =>
  Effect.gen(function* () {
    if (files.length > 50)
      return yield* new ReviewInputError({ message: "Review exceeds 50 files." });

    const bytes = Array.reduce(files, 0, (sum, file) => sum + Buffer.byteLength(file.source));

    if (bytes > 512 * 1024)
      return yield* new ReviewInputError({ message: "Review exceeds 512 KiB of source." });

    const entries = yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const active = yield* selectTraits(file, traits);
        const parts = chunks(file);

        return { path: file.path, active, parts, assessments: parts.length * active.length };
      }),
    );

    const assessments = Array.reduce(entries, 0, (sum, entry) => sum + entry.assessments);

    if (assessments > 2000)
      return yield* new ReviewInputError({ message: "Review exceeds 2,000 assessments." });

    return { entries, assessments, bytes };
  });

export const reviewFile = (parts: ReadonlyArray<Source>, active: ReadonlyArray<Trait.Trait>) =>
  Effect.forEach(parts, (source) => TraitEvaluation.evaluateAll(active, source), {
    concurrency: "unbounded",
  }).pipe(Effect.map(Array.flatten));

export const formatFinding = (evaluation: TraitEvaluation.TraitEvaluation) => {
  const location = evaluation.source.location;
  const isFile = location !== undefined && SourceLocation.guards.File(location);
  const path = isFile ? location.path.replaceAll(/[\r\n\t]/g, " ") : "unknown";
  const start = isFile ? location.startLine : 1;
  const end = start + evaluation.source.text.split("\n").length - 1;

  return `${path}: lines ${start}–${end}: ${evaluation.assessment.classification}: ${evaluation.trait.name}`;
};

export const assessmentExitCode = (results: ReadonlyArray<TraitEvaluation.TraitEvaluation>) =>
  results.some(TraitEvaluation.requiresReview) ? 1 : 0;
