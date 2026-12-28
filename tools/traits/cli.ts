import { Array, Console, Data, Effect, Layer, Match, Schema, Semaphore } from "effect";
import { FetchHttpClient } from "effect/http";
import { TraitsConfig } from "traits";
import { TraitsContext } from "traits/TraitsContext";
import * as TraitEvaluation from "traits/TraitEvaluation";
import config from "../../traits.ts";
import * as Changes from "./changes.ts";
import * as Catalog from "./catalog.ts";
import * as Review from "./review.ts";

class MissingProxy extends Data.TaggedError("MissingProxy") {}

class MissingAssessments extends Data.TaggedError("MissingAssessments") {}

const program = Effect.gen(function* () {
  const dryRun = process.argv[2] === "--dry-run";
  const args = process.argv.slice(dryRun ? 3 : 2);

  if (args.length === 1 && args[0] === "--help") {
    yield* Console.log(Changes.usage);

    return 0;
  }

  const target = yield* Changes.parseArgs(args);
  const settings = yield* Schema.decodeEffect(TraitsConfig)(config);
  const root = yield* Changes.repositoryRoot(process.cwd());

  const files = yield* Changes.changedFiles(target, {
    directory: root,
    excludes: settings.excludes,
    excludeGitignored: settings.excludeGitignored,
  });

  const traits = yield* Catalog.loadTraits(root);

  if (Array.isReadonlyArrayEmpty(files)) {
    yield* Console.log("No files selected; no assessment performed.");

    return 0;
  }

  const plan = yield* Review.planReview(files, traits);

  if (dryRun) {
    yield* Effect.forEach(
      plan.entries,
      ({ path, parts, assessments }) =>
        Console.log(
          `${path.endsWith(".rs") ? "Rust" : "TypeScript"} ${path.replaceAll(/[\r\n\t]/g, " ")}: ${parts.length} chunks, ${assessments} assessments`,
        ),
      { discard: true },
    );

    yield* Console.log(
      `Preview only: ${files.length} files, ${plan.bytes} bytes, ${plan.assessments} assessments. Nothing sent.`,
    );

    return 0;
  }

  if (
    process.env["__VARLOCK_PROXY_CHILD"] !== "1" ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env["HTTPS_PROXY"] ?? "")
  ) {
    return yield* new MissingProxy();
  }

  const reviews = Array.map(plan.entries, ({ parts, active }) => Review.reviewFile(parts, active));

  const semaphore = yield* Semaphore.make(
    settings.decisionConcurrency === "unbounded" ? 4 : settings.decisionConcurrency,
  );

  const fileSemaphore = yield* Semaphore.make(
    settings.fileReadConcurrency === "unbounded" ? 4 : settings.fileReadConcurrency,
  );

  const context = TraitsContext.of({
    configRoot: root,
    config: settings,
    excludes: settings.excludes,
    asDecision: semaphore.withPermits(1),
    asFileRead: fileSemaphore.withPermits(1),
  });

  const reviewed = yield* Effect.all(reviews, { concurrency: 4 }).pipe(
    Effect.provideService(TraitsContext, context),
    Effect.provide(config.layerDecisionModel.pipe(Layer.provide(FetchHttpClient.layer))),
  );

  const results = Array.flatten(reviewed);

  if (Array.isReadonlyArrayEmpty(results)) {
    return yield* new MissingAssessments();
  }

  const findings = Array.filter(results, TraitEvaluation.requiresReview);

  yield* Effect.forEach(findings, (finding) => Console.error(Review.formatFinding(finding)), {
    discard: true,
  });

  yield* Console.log(`Traits reviewed ${files.length} files: ${findings.length} findings.`);

  return Review.assessmentExitCode(results);
}).pipe(
  Effect.provideService(Review.FileClassifier, Review.classifyPath),
  Effect.catch((error) => {
    const message = Match.value(error).pipe(
      Match.tags({
        InvalidArguments: () => Changes.usage,
        RepositoryNotFound: () => "Could not locate the repository.",
        RevisionReadFailed: ({ base }) => `Could not select changes against ${base}.`,
        SourceReadFailed: ({ path }) => `Could not read ${path}.`,
        NonRegularBlob: ({ path }) => `Not a regular file: ${path}`,
        OutsideRepository: ({ path }) => `Path resolves outside the repository: ${path}`,
        CatalogUnavailable: ({ dir }) => `Could not list trait definitions in ${dir}.`,
        TraitUnreadable: ({ path }) => `Could not read trait ${path}.`,
        TraitNameMismatch: ({ traitName, path }) =>
          `Trait ${traitName} does not match filename ${path}.`,
        DuplicateTraits: () => "Duplicate trait names.",
        UnapprovedIgnore: ({ trait, path }) =>
          `Unapproved traits-ignore-file directive for ${trait} in ${path}.`,
        UncoveredFile: ({ path }) => `No applicable traits for ${path}.`,
        TooManyFiles: ({ count }) => `Review has ${count} files; limit is 50.`,
        SourceTooLarge: ({ bytes }) => `Review has ${bytes} source bytes; limit is 512 KiB.`,
        TooManyAssessments: ({ count }) => `Review has ${count} assessments; limit is 2,000.`,
        MissingProxy: () => "Run review:traits through the local Varlock proxy.",
        MissingAssessments: () => "Selected files produced no assessments.",
      }),
      Match.orElse((external) => globalThis.String(external)),
    );

    return Console.error(`Traits review failed: ${message}`).pipe(Effect.as(2));
  }),
);

process.exitCode = await Effect.runPromise(program);
