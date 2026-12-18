import { Effect, Schema } from "effect";

const GreetingInput = Schema.Struct({
  name: Schema.NonEmptyString,
});

const decodeGreetingInput = Schema.decodeUnknownEffect(GreetingInput);

/**
 * Decode untrusted input and greet the named recipient.
 *
 * @category programs
 * @since 0.0.0
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { program } from "./program.ts";
 *
 * const greeting = await Effect.runPromise(program({ name: "Ada" }));
 * ```
 */
export const program = (input: unknown) =>
  decodeGreetingInput(input).pipe(Effect.map(({ name }) => `Hello, ${name}!`));
