import { NodeServices } from "@effect/platform-node";
import { Array, Effect, Exit, FileSystem, Path, Predicate, Schema, identity } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import { DecisionModel } from "effect/ai";
import { Trait, TraitsConfig } from "traits";
import { Assessment } from "traits/Assessment";
import { TraitsContext } from "traits/TraitsContext";
import config from "../traits.ts";
import { TraitEvaluation } from "traits/TraitEvaluation";
import * as Changes from "../tools/traits/changes.ts";
import * as Catalog from "../tools/traits/catalog.ts";
import * as Review from "../tools/traits/review.ts";

const exampleRule = Trait.Trait.make({
  name: Trait.TraitName.make("test-rule"),
  subject: "Code",
  requirement: "Be correct",
  purpose: "Correctness",
});

it.effect("rejects a selected file without applicable traits", () =>
  Effect.gen(function* () {
    const file = { path: "src/example.ts", source: "hello" };

    const error = yield* Effect.flip(Review.planReview([file], []));

    expect(error).toSatisfy(Predicate.isTagged("UncoveredFile"));
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);

it.effect("accepts exactly 512 KiB and rejects one more UTF-8 byte", () =>
  Effect.gen(function* () {
    const file = { path: "src/example.ts", source: "é".repeat(262_144) };
    const oversized = { ...file, source: file.source + "x" };

    const plan = yield* Review.planReview([file], [exampleRule]);
    const error = yield* Effect.flip(Review.planReview([oversized], [exampleRule]));

    expect(plan.bytes).toBe(524_288);
    expect(plan.assessments).toBe(1);
    expect(error).toSatisfy(Predicate.isTagged("SourceTooLarge"));
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);

it.effect("lets an injected classifier route a source path to test-only rules", () =>
  Effect.gen(function* () {
    const rule = Trait.Trait.make({
      ...exampleRule,
      name: Trait.TraitName.make("test-observable-behavior"),
    });

    const file = { path: "src/example.ts", source: "" };

    const plan = yield* Review.planReview([file], [rule]);

    expect(plan.assessments).toBe(1);
  }).pipe(Effect.provideService(Review.FileClassifier, () => "Test")),
);

it.effect("accepts the default, working-tree and pinned selection modes", () =>
  Effect.gen(function* () {
    const sha = "a".repeat(40);

    const local = yield* Changes.parseArgs([]);
    const branch = yield* Changes.parseArgs(["--base", "origin/main"]);
    const pinned = yield* Changes.parseArgs(["--base", sha, "--commit", sha]);
    const invalid = yield* Effect.flip(Changes.parseArgs(["--base", "main", "--commit", sha]));

    expect(local).toEqual({ base: "main" });
    expect(branch).toEqual({ base: "origin/main" });
    expect(pinned).toEqual({ base: sha, commit: sha });
    expect(invalid).toSatisfy(Predicate.isTagged("InvalidArguments"));
  }),
);

it.effect("evaluates every planned chunk with an injected decision provider", () =>
  Effect.gen(function* () {
    const settings = yield* Schema.decodeEffect(TraitsConfig)(config);

    const answer = Schema.TaggedStruct("Classify", {
      label: Assessment.fields.classification,
      probabilities: Assessment.fields.probabilities,
    });

    const model = yield* DecisionModel.make({
      decide: () =>
        Effect.succeed({
          answers: {
            "test-rule": answer.make({
              label: "violation",
              probabilities: { compliant: 0, violation: 1, "not-applicable": 0, inconclusive: 0 },
            }),
          },
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
    });

    const file = { path: "src/example.ts", source: "line\n".repeat(200) + "last" };

    const results = yield* Review.reviewFile(Review.chunks(file), [exampleRule]).pipe(
      Effect.provideService(DecisionModel.DecisionModel, model),
      Effect.provideService(TraitsContext, {
        configRoot: ".",
        config: settings,
        excludes: settings.excludes,
        asDecision: identity,
        asFileRead: identity,
      }),
    );

    expect(Array.map(results, Review.formatFinding)).toEqual([
      "src/example.ts: lines 1–200: violation: test-rule",
      "src/example.ts: lines 201–201: violation: test-rule",
    ]);
  }),
);

it("fails review on an inconclusive assessment and reports the chunk range", () => {
  const source = globalThis.Array.from({ length: 205 }, (_, i) => `line ${i + 1}`).join("\n");
  const parts = Review.chunks({ path: "src/example.ts", source });
  const second = parts[1];

  expect(parts).toHaveLength(2);
  expect(second).toBeDefined();

  if (second === undefined) return;

  const trait = Trait.Trait.make({
    name: Trait.TraitName.make("test-rule"),
    subject: "Code",
    requirement: "Be correct",
    purpose: "Correctness",
  });

  const evaluation = TraitEvaluation.make({
    trait,
    source: second,
    assessment: {
      classification: "inconclusive",
      probabilities: { compliant: 0, violation: 0, "not-applicable": 0, inconclusive: 1 },
    },
  });

  expect(Review.assessmentExitCode([evaluation])).toBe(1);
  expect(Review.assessmentExitCode([])).toBe(0);
  expect(Review.formatFinding(evaluation)).toBe(
    "src/example.ts: lines 201–205: inconclusive: test-rule",
  );
});

it.effect("loads our checked-in traits", () =>
  Effect.gen(function* () {
    const traits = yield* Catalog.loadTraits(".");
    const names = traits.map((trait) => trait.name);

    expect(names).toContain("avoid-nested-ternaries");
    expect(names).toContain("represent-outcomes-as-algebraic-values");
    expect(names).toContain("test-effects-with-effect-vitest");

    const rust = yield* Review.selectTraits(
      { path: "crates/greeting/src/lib.rs", source: "" },
      traits,
    );

    const typescript = yield* Review.selectTraits(
      { path: "tools/traits/cli.ts", source: "" },
      traits,
    );

    expect(rust.map((trait) => trait.name)).toEqual(
      names.filter((name) => name.startsWith("rust-")),
    );
    expect(rust.map((trait) => trait.name)).toContain("rust-use-module-directories");
    expect(typescript.some((trait) => trait.name.startsWith("rust-"))).toBe(false);
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);

it.effect("selects untracked working files and reads pinned files from their commit", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "traits-git-" });

    const git = (...args: ReadonlyArray<string>) => {
      const command = ChildProcess.make("git", ["-C", root, ...args]);

      return spawner.string(command).pipe(Effect.map((output) => output.trim()));
    };

    yield* git("init", "-q");
    yield* git("config", "user.email", "test@example.invalid");
    yield* git("config", "user.name", "Test");
    yield* fs.makeDirectory(path.join(root, "src"));

    const nestedRoot = yield* Changes.repositoryRoot(path.join(root, "src"));
    const actualRoot = yield* fs.realPath(root);
    expect(nestedRoot).toBe(actualRoot);

    yield* fs.writeFileString(path.join(root, "src", "example.ts"), "base");
    yield* git("add", ".");
    yield* git("commit", "-qm", "base");
    const base = yield* git("rev-parse", "HEAD");

    yield* fs.writeFileString(path.join(root, "src", "example.ts"), "pinned");
    const reviewer = "tools/traits/review.ts";
    const workspace = "packages/core/src/index.ts";
    const library = "crates/example/src/lib.rs";
    const buildScript = "crates/example/build.rs";

    for (const file of [
      reviewer,
      workspace,
      library,
      buildScript,
      "crates/example/Cargo.toml",
      "tools/other.ts",
      "tools/traits/note.md",
    ]) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFileString(path.join(root, file), "pinned");
    }

    yield* git("add", ".");
    yield* git("commit", "-qm", "change");
    const commit = yield* git("rev-parse", "HEAD");

    const integration = "crates/example/tests/public.rs";
    yield* fs.makeDirectory(path.dirname(path.join(root, integration)));
    yield* fs.writeFileString(path.join(root, integration), "untracked");
    yield* fs.writeFileString(path.join(root, library), "working");
    yield* fs.writeFileString(path.join(root, reviewer), "working");
    yield* fs.writeFileString(path.join(root, "tools/traits/new.ts"), "untracked");
    yield* fs.writeFileString(path.join(root, "src", "example.ts"), "working");
    yield* fs.writeFileString(path.join(root, "src", "new.ts"), "untracked");
    yield* fs.writeFileString(path.join(root, ".gitignore"), "src/ignored.ts\n");
    yield* fs.writeFileString(path.join(root, "src", "ignored.ts"), "ignored");

    const selection = { directory: root, excludes: [], excludeGitignored: true };

    const pinned = yield* Changes.changedFiles({ base, commit }, selection);
    expect(pinned).toEqual([
      { path: buildScript, source: "pinned" },
      { path: library, source: "pinned" },
      { path: workspace, source: "pinned" },
      { path: "src/example.ts", source: "pinned" },
      { path: reviewer, source: "pinned" },
    ]);

    const working = yield* Changes.changedFiles(
      { base },
      { ...selection, excludes: ["src/new.ts", "tools/traits/*.ts", "crates/**/*.rs"] },
    );

    expect(working).toEqual([
      { path: workspace, source: "pinned" },
      { path: "src/example.ts", source: "working" },
    ]);

    const all = yield* Changes.changedFiles({ base }, selection);
    expect(all).toEqual([
      { path: buildScript, source: "pinned" },
      { path: library, source: "working" },
      { path: integration, source: "untracked" },
      { path: workspace, source: "pinned" },
      { path: "src/example.ts", source: "working" },
      { path: "src/new.ts", source: "untracked" },
      { path: "tools/traits/new.ts", source: "untracked" },
      { path: reviewer, source: "working" },
    ]);

    const includingIgnored = yield* Changes.changedFiles(
      { base },
      { ...selection, excludeGitignored: false },
    );

    expect(includingIgnored.map((file) => file.path)).toContain("src/ignored.ts");

    const outside = yield* fs.makeTempFileScoped({ prefix: "traits-outside-" });
    yield* fs.symlink(outside, path.join(root, "src", "escape.ts"));

    const escaped = yield* Changes.changedFiles({ base }, selection).pipe(Effect.exit);
    expect(Exit.isFailure(escaped)).toBe(true);

    yield* git("add", "src/escape.ts");
    yield* git("commit", "-qm", "symlink");
    const symlinkCommit = yield* git("rev-parse", "HEAD");

    const pinnedSymlink = yield* Changes.changedFiles(
      { base, commit: symlinkCommit },
      selection,
    ).pipe(Effect.exit);

    expect(Exit.isFailure(pinnedSymlink)).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects file directives without exception approval", () =>
  Effect.gen(function* () {
    const trait = Trait.Trait.make({
      name: Trait.TraitName.make("test-rule"),
      subject: "Code",
      requirement: "Be correct",
      purpose: "Correctness",
    });

    const source = [
      "// traits-ignore-file test-rule: fixture",
      ...globalThis.Array.from({ length: 220 }, () => "code"),
    ].join("\n");

    const file = { path: "test/example.test.ts", source };
    expect(Review.chunks(file)).toHaveLength(2);

    const result = yield* Review.selectTraits(file, [trait]).pipe(Effect.exit);
    expect(Exit.isFailure(result)).toBe(true);
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);

const makeTrait = (name: string) =>
  Trait.Trait.make({
    name: Trait.TraitName.make(name),
    subject: "Code",
    requirement: "Correct",
    purpose: "Quality",
  });

it.effect("never mixes Rust and TypeScript traits or silently skips an uncovered file", () =>
  Effect.gen(function* () {
    const rust = makeTrait("rust-fixture");
    const typescript = makeTrait("fixture");
    const traits = [rust, typescript];
    const library = { path: "crates/demo/src/lib.rs", source: "" };
    const reviewer = { path: "tools/traits/review.ts", source: "" };

    const forLibrary = yield* Review.selectTraits(library, traits);
    const forReviewer = yield* Review.selectTraits(reviewer, traits);
    expect(forLibrary).toEqual([rust]);
    expect(forReviewer).toEqual([typescript]);

    const missing = yield* Review.selectTraits(library, [typescript]).pipe(Effect.flip);
    expect(missing).toMatchObject({ path: library.path });
    const empty = yield* Review.selectTraits(reviewer, []).pipe(Effect.flip);
    expect(empty).toMatchObject({ path: reviewer.path });
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);

it.effect("routes source, test and spec files with the project classifier", () =>
  Effect.gen(function* () {
    const traits = [
      makeTrait("bound-and-filter-retries"),
      makeTrait("test-observable-behavior"),
      makeTrait("another-trait"),
    ];

    const source = yield* Review.selectTraits({ path: "src/example.ts", source: "" }, traits);
    expect(Array.map(source, (trait) => trait.name)).toEqual([
      "bound-and-filter-retries",
      "another-trait",
    ]);

    for (const path of [
      "test/example.ts",
      "packages/demo/test/example.ts",
      "src/example.test.ts",
      "apps/demo/src/example.spec.ts",
    ]) {
      const selected = yield* Review.selectTraits({ path, source: "" }, traits);
      expect(Array.map(selected, (trait) => trait.name)).toEqual([
        "test-observable-behavior",
        "another-trait",
      ]);
    }
  }).pipe(Effect.provideService(Review.FileClassifier, Review.classifyPath)),
);
