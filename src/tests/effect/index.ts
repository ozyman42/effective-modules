export { gen, log, catchTag, fn, runPromise, runPromiseExit, provide, type Effect, provideService, succeed } from "effect/Effect";
export { isFailure } from "effect/Exit";
export { squash } from "effect/Cause";
export { getOption as getContextOption, type Context, type Service } from "effect/Context";
export { isSome, isNone } from "effect/Option";
export { provideMerge, type Layer } from "effect/Layer";
export { FileSystem, layerNoop } from "effect/FileSystem";
export { value, tagsExhaustive } from "effect/Match";
export { TaggedError } from "effect/Data";

import { layer, make as makeLogger } from "effect/Logger";
import { head } from "effect/Array";
import { isNone } from "effect/Option";
import type { Cause } from "effect/Cause";
import { type ServiceClass, Service } from "effect/Context";

export function layerWithLogToArray(logs: string[]) {
  return layer([
    makeLogger(({ message }) => {
      logs.push(Array.isArray(message) ? message.map(String).join(" ") : String(message));
    }),
  ]);
}

export function matchCause<E, R>(
  cause: Cause<E>,
  handlers: {
    empty: () => R;
    fail: (error: E) => R;
    die: (defect: unknown) => R;
    interrupt: () => R;
  },
): R {
  const maybeFirst = head(cause.reasons);
  if (isNone(maybeFirst)) return handlers.empty();
  const first = maybeFirst.value;
  if (first._tag === "Die") return handlers.die(first.defect);
  if (first._tag === "Interrupt") return handlers.interrupt();
  return handlers.fail(first.error);
}

export function ServiceClass<Self, Id extends string, Interface>(id: Id): ServiceClass<Self, Id, Interface> {
  return Service<Self, Interface>()(id);
}
