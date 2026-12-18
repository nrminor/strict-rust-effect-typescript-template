import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { program } from "../src/program.ts";

it.effect("greets the recipient from valid input", () =>
  Effect.gen(function* () {
    const greeting = yield* program({ name: "Ada" });

    expect(greeting).toBe("Hello, Ada!");
  }),
);

it.effect("reports an empty recipient name in the Effect error channel", () =>
  Effect.gen(function* () {
    const failure = yield* program({ name: "" }).pipe(Effect.flip);

    expect(failure).toBeInstanceOf(Schema.SchemaError);
  }),
);
