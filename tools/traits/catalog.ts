import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Array, Data, Effect, HashSet } from "effect";
import { Trait } from "traits";

class CatalogUnavailable extends Data.TaggedError("CatalogUnavailable")<{
  readonly dir: string;
  readonly cause: unknown;
}> {}

class TraitUnreadable extends Data.TaggedError("TraitUnreadable")<{
  readonly path: string;
  readonly cause: unknown;
}> {}

class TraitNameMismatch extends Data.TaggedError("TraitNameMismatch")<{
  readonly path: string;
  readonly traitName: string;
}> {}

class DuplicateTraits extends Data.TaggedError("DuplicateTraits") {}

/** Parse the trusted checkout's catalog and check that filenames match unique rule names. */
export const loadTraits = (root: string) =>
  Effect.gen(function* () {
    const dir = resolve(root, ".agents/traits");

    const paths = yield* Effect.try({
      try: () =>
        readdirSync(dir)
          .filter((name) => name.endsWith(".md"))
          .sort((a, b) => a.localeCompare(b)),
      catch: (cause) => new CatalogUnavailable({ dir, cause }),
    });

    const traits = yield* Effect.forEach(paths, (name) =>
      Effect.gen(function* () {
        const path = resolve(dir, name);

        const text = yield* Effect.try({
          try: () => readFileSync(path, "utf8"),
          catch: (cause) => new TraitUnreadable({ path, cause }),
        });

        const trait = yield* Trait.parse(text, path);

        if (`${trait.name}.md` !== name) {
          return yield* new TraitNameMismatch({ path, traitName: trait.name });
        }

        return trait;
      }),
    );

    if (
      HashSet.size(HashSet.fromIterable(Array.map(traits, (trait) => trait.name))) !== traits.length
    ) {
      return yield* new DuplicateTraits();
    }

    return traits;
  });
