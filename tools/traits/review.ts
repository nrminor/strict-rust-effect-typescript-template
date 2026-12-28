import { posix } from "node:path";
import { Array, Context, Data, Effect, Filter, HashSet, Match, Option } from "effect";
import { Trait } from "traits";
import { Source, SourceLocation } from "traits/Source";
import * as TraitEvaluation from "traits/TraitEvaluation";
import { traitIgnores } from "traits/traitIgnores";

import type { ReviewFile } from "./changes.ts";

class UnapprovedIgnore extends Data.TaggedError("UnapprovedIgnore")<{
  readonly path: string;
  readonly trait: string;
}> {}

class UncoveredFile extends Data.TaggedError("UncoveredFile")<{ readonly path: string }> {}

class TooManyFiles extends Data.TaggedError("TooManyFiles")<{ readonly count: number }> {}

class SourceTooLarge extends Data.TaggedError("SourceTooLarge")<{ readonly bytes: number }> {}

class TooManyAssessments extends Data.TaggedError("TooManyAssessments")<{
  readonly count: number;
}> {}

/** Split a snapshot into 200-line excerpts with one-based source locations. */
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

/** Provides the role that determines which rules apply to a path. */
export const FileClassifier = Context.Service<(path: string) => FileRole>("traits/FileClassifier");

/** Classify Rust files separately from TypeScript source and test files. */
export const classifyPath = FileClassifier.of((path) => {
  if (path.endsWith(".rs")) {
    return "Rust";
  }

  const filename = posix.basename(path);
  const inTestDirectory = posix.dirname(path).split("/").includes("test");

  return inTestDirectory || filename.includes(".test.") || filename.includes(".spec.")
    ? "Test"
    : "Source";
});

/** Select applicable rules or reject uncovered files and unapproved suppressions. */
export const selectTraits = (file: ReviewFile, traits: ReadonlyArray<Trait.Trait>) =>
  Effect.gen(function* () {
    const ignored = traitIgnores(file.source);
    const rejected = Array.findFirst(traits, (trait) => ignored.has(trait.name));

    if (Option.isSome(rejected)) {
      return yield* new UnapprovedIgnore({ path: file.path, trait: rejected.value.name });
    }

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

    if (Array.isReadonlyArrayEmpty(active)) {
      return yield* new UncoveredFile({ path: file.path });
    }

    return active;
  });

/** Check coverage and cost limits for the complete snapshot before inference. */
export const planReview = (files: ReadonlyArray<ReviewFile>, traits: ReadonlyArray<Trait.Trait>) =>
  Effect.gen(function* () {
    if (files.length > 50) {
      return yield* new TooManyFiles({ count: files.length });
    }

    const bytes = Array.reduce(files, 0, (sum, file) => sum + Buffer.byteLength(file.source));

    if (bytes > 512 * 1024) {
      return yield* new SourceTooLarge({ bytes });
    }

    const entries = yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const active = yield* selectTraits(file, traits);
        const parts = chunks(file);

        return { path: file.path, active, parts, assessments: parts.length * active.length };
      }),
    );

    const assessments = Array.reduce(entries, 0, (sum, entry) => sum + entry.assessments);

    if (assessments > 2000) {
      return yield* new TooManyAssessments({ count: assessments });
    }

    return { entries, assessments, bytes };
  });

/** Evaluate a file’s planned excerpts with the supplied decision model. */
export const reviewFile = (parts: ReadonlyArray<Source>, active: ReadonlyArray<Trait.Trait>) =>
  Effect.forEach(parts, (source) => TraitEvaluation.evaluateAll(active, source), {
    concurrency: 4,
  }).pipe(Effect.map(Array.flatten));

/** Render the file, line range, classification, and trait name without source text or raw model responses. */
export const formatFinding = (evaluation: TraitEvaluation.TraitEvaluation) => {
  const location = evaluation.source.location;
  const isFile = location !== undefined && SourceLocation.guards.File(location);
  const path = isFile ? location.path.replaceAll(/[\r\n\t]/g, " ") : "unknown";
  const start = isFile ? location.startLine : 1;
  const end = start + evaluation.source.text.split("\n").length - 1;

  return `${path}: lines ${start}–${end}: ${evaluation.assessment.classification}: ${evaluation.trait.name}`;
};

/** Return the CLI status for completed assessments, including inconclusive results. */
export const assessmentExitCode = (results: ReadonlyArray<TraitEvaluation.TraitEvaluation>) =>
  results.some(TraitEvaluation.requiresReview) ? 1 : 0;
