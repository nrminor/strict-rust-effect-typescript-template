import { Array, Console, Effect, Layer, Schema, Semaphore } from "effect";
import { FetchHttpClient } from "effect/http";
import { TraitsConfig } from "traits";
import { TraitsContext } from "traits/TraitsContext";
import * as TraitEvaluation from "traits/TraitEvaluation";
import config from "../../traits.ts";
import {
  FileClassifier,
  ReviewInputError,
  classifyPath,
  assessmentExitCode,
  changedFiles,
  formatFinding,
  loadTraits,
  parseArgs,
  reviewFile,
  repositoryRoot,
  planReview,
} from "./review.ts";

const program = Effect.gen(function* () {
  const dryRun = process.argv[2] === "--dry-run";

  const args = yield* Effect.try({
    try: () => parseArgs(process.argv.slice(dryRun ? 3 : 2)),
    catch: (cause) => new ReviewInputError({ message: "Invalid arguments", cause }),
  });

  if (args === "help") {
    yield* Console.log("Usage: review:traits [--dry-run] [--base <ref> [--commit <sha>] | --help]");

    return 0;
  }

  const settings = yield* Schema.decodeEffect(TraitsConfig)(config);
  const root = yield* repositoryRoot(process.cwd());
  const files = yield* changedFiles(args, settings.excludes, settings.excludeGitignored, root);
  const traits = yield* loadTraits(root);

  if (Array.isReadonlyArrayEmpty(files)) {
    yield* Console.log("No files selected; no assessment performed.");

    return 0;
  }

  const plan = yield* planReview(files, traits);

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
  )
    return yield* new ReviewInputError({
      message: "Run review:traits through the local Varlock proxy.",
    });

  const reviews = Array.map(plan.entries, ({ parts, active }) => reviewFile(parts, active));

  const semaphore = yield* Semaphore.make(
    settings.decisionConcurrency === "unbounded"
      ? globalThis.Number.MAX_SAFE_INTEGER
      : settings.decisionConcurrency,
  );

  const fileSemaphore = yield* Semaphore.make(
    settings.fileReadConcurrency === "unbounded"
      ? globalThis.Number.MAX_SAFE_INTEGER
      : settings.fileReadConcurrency,
  );

  const context = TraitsContext.of({
    configRoot: root,
    config: settings,
    excludes: settings.excludes,
    asDecision: semaphore.withPermits(1),
    asFileRead: fileSemaphore.withPermits(1),
  });

  const reviewed = yield* Effect.all(reviews, { concurrency: "unbounded" }).pipe(
    Effect.provideService(TraitsContext, context),
    Effect.provide(config.layerDecisionModel.pipe(Layer.provide(FetchHttpClient.layer))),
  );

  const results = Array.flatten(reviewed);

  if (Array.isReadonlyArrayEmpty(results)) {
    return yield* new ReviewInputError({ message: "Selected files produced no assessments." });
  }

  const findings = Array.filter(results, TraitEvaluation.requiresReview);
  yield* Effect.forEach(findings, (finding) => Console.error(formatFinding(finding)), {
    discard: true,
  });
  yield* Console.log(`Traits reviewed ${files.length} files: ${findings.length} findings.`);

  return assessmentExitCode(results);
}).pipe(
  Effect.provideService(FileClassifier, classifyPath),
  Effect.catch((error) =>
    Console.error(`Traits review failed: ${globalThis.String(error)}`).pipe(Effect.as(2)),
  ),
);

process.exitCode = await Effect.runPromise(program);
