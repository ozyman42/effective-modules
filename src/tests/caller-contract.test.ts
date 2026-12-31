import { expect, test } from "bun:test";
import { EffectiveModulesError, EffectiveModulesErrorReason, effunct, implementing, type EffectGen, type Initialize } from "..";
import { Module, modules } from "./modules";
import { OneImpl } from "./modules/one/impl";
import { TwoImpl } from "./modules/two/impl";
import { ThreeImpl } from "./modules/three/impl";
import { Two, type ITwo } from "./modules/two/interface";
import type { IOne } from "./modules/one/interface";
import type { IThree } from "./modules/three/interface";
import { OtherError, PossibleError } from "./errors";
import {
  gen,
  provide,
  provideMerge,
  runPromise,
  runPromiseExit,
  isFailure,
  squash,
  getContextOption,
  isSome,
  isNone,
  type Context,
  type Effect,
  type fn,
  type Layer,
  type Service,
} from "./effect";

// What callers of effective-modules rely on, pinned at run time and in types.

async function failureOf(effect: Effect<unknown, unknown, never>): Promise<unknown> {
  const exit = await runPromiseExit(effect);
  return isFailure(exit) ? squash(exit.cause) : "the effect succeeded";
}

test("mockLayer with no argument dies on every method, naming it", async () => {
  const failure = await failureOf(
    gen(function* () {
      const three = yield* modules.three;
      return yield* three.hello();
    }).pipe(provide(ThreeImpl.mockLayer())),
  );
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toHaveProperty("message", "Property hello not implemented on mock for three");
});

/** Returns the value it is given, and compiles only when the value's type is exactly Expected: `any` is refused too. */
function exactly<Expected>() {
  return <Actual>(value: Actual, ..._exact: Equal<Actual, Expected> extends true ? [] : [never]): Actual => value;
}

test("a mocked method's parameters are typed from the module", async () => {
  const seen: Array<unknown> = [];
  const mocked = OneImpl.mockLayer({
    *DoThing(argOne) {
      seen.push(exactly<number>()(argOne));
      return { hello: "world" };
    },
    *OtherThing(argTwo) {
      seen.push(exactly<string>()(argTwo));
    },
  });
  await runPromise(
    gen(function* () {
      const one = yield* modules.one;
      yield* one.OtherThing("two");
      yield* one.DoThing(1);
    }).pipe(provide(mocked.pipe(provideMerge(TwoImpl.Layer)))),
  );
  expect(seen).toEqual(["two", 1]);
});

test("the dependencies an initializer returns are what this.dependencies, getDependency and this.context hold", async () => {
  const twoFromInitializer: ITwo = {
    *FinalThing() {
      return "from the initializer";
    },
  };
  const seen: Array<unknown> = [];
  class OneWithOwnTwo extends implementing(modules.one).uses(Two) implements IOne {
    constructor() {
      super(function* () {
        return { TWO: twoFromInitializer };
      });
    }
    *DoThing(): fn.Return<{ hello: "world" }, never, Two> {
      seen.push(this.dependencies.TWO, this.getDependency(Two));
      seen.push(
        yield* gen(function* () {
          return yield* Two;
        }).pipe(provide(this.context)),
      );
      return { hello: "world" };
    }
    *OtherThing(): fn.Return<void, PossibleError> {}
  }
  await runPromise(
    gen(function* () {
      const one = yield* modules.one;
      yield* one.DoThing(1);
    }).pipe(provide(OneWithOwnTwo.Layer.pipe(provideMerge(TwoImpl.Layer)))),
  );
  expect(seen).toEqual([twoFromInitializer, twoFromInitializer, twoFromInitializer]);
});

test("an initializer runs for a module with no dependencies", async () => {
  const ran: Array<string> = [];
  class ThreeWithInitializer extends implementing(modules.three) implements IThree {
    constructor() {
      super(function* () {
        ran.push("initializer");
      });
    }
    *hello(): fn.Return<"world"> {
      return "world";
    }
  }
  await runPromise(
    gen(function* () {
      yield* modules.three;
    }).pipe(provide(ThreeWithInitializer.Layer)),
  );
  expect(ran).toEqual(["initializer"]);
});

test("this.context holds the dependencies .uses names and no other service", async () => {
  const found: Array<boolean> = [];
  class OneUsingTwo extends implementing(modules.one).uses(Two) implements IOne {
    *DoThing(): fn.Return<{ hello: "world" }, never, Two> {
      found.push(isSome(getContextOption(this.context, Two)), isNone(getContextOption(this.context, modules.three)));
      return { hello: "world" };
    }
    *OtherThing(): fn.Return<void, PossibleError> {}
  }
  await runPromise(
    gen(function* () {
      const one = yield* modules.one;
      yield* one.DoThing(1);
    }).pipe(provide(OneUsingTwo.Layer.pipe(provideMerge(TwoImpl.Layer), provideMerge(ThreeImpl.Layer)))),
  );
  expect(found).toEqual([true, true]);
});

test("methods are bound to the instance, so they can be passed around", async () => {
  class ThreeUsingThis extends implementing(modules.three) implements IThree {
    private readonly greeting = "world" as const;
    *hello(): fn.Return<"world"> {
      return this.greeting;
    }
  }
  const results = await runPromise(
    gen(function* () {
      const three = yield* modules.three;
      const hello = three.hello;
      return { name: hello.name, result: yield* hello() };
    }).pipe(provide(ThreeUsingThis.Layer)),
  );
  expect(results).toEqual({ name: "bound hello", result: "world" });
});

test("an initializer that leaves out a dependency fails with the module's and the dependency's keys", async () => {
  // The type claims TWO, but the object has no such property, as plain JavaScript or a stale build could return.
  class DeclaresTwoWithoutSettingIt {
    declare readonly TWO: ITwo;
  }
  class OneMissingTwo extends implementing(modules.one).uses(Two) {
    constructor() {
      super(function* () {
        return new DeclaresTwoWithoutSettingIt();
      });
    }
  }
  const failure = await failureOf(
    gen(function* () {
      yield* modules.one;
    }).pipe(provide(OneMissingTwo.Layer.pipe(provideMerge(TwoImpl.Layer)))),
  );
  expect(failure).toBeInstanceOf(EffectiveModulesError);
  expect(failure).toHaveProperty("reason", EffectiveModulesErrorReason.CustomInitializerMissingDependencies);
  expect(failure).toHaveProperty("message", "Module construction failure. Module one supposedly uses TWO, but initializer provides no implementation for this");
});

test("the error reasons keep their names and values", () => {
  const namesAndValues: ReadonlyArray<readonly [string, string]> = Object.entries(EffectiveModulesErrorReason);
  expect(namesAndValues).toEqual([
    ["ContextNotInitialized", "ContextNotInitialized"],
    ["DependenciesNotInitialized", "DependenciesNotInitialized"],
    ["TryingToInstantiateSuperclass", "TryingToInstantiateSuperclass"],
    ["TryingToCreateModuleDependingOnItself", "TryingToCreateModuleDependingOnItself"],
    ["CustomInitializerMissingDependencies", "CustomInitializedMissingDependencies"],
    ["PassedNothingToUses", "PassedNothingToUses"],
    ["PassedNonTagToUses", "PassedNonTagToUses"],
    ["PassedNonTagToImplementing", "PassedNonTagToImplementing"],
    ["PassedNonStringEnumToInterfaces", "PassedNonStringEnumToInterfaces"],
  ]);
});

// The types callers see. Each line fails the type check when the type it names changes.

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<Check extends true> = Check;

const OneBase = implementing(modules.one).uses(Two, modules.three);
const ThreeBase = implementing(modules.three);

test("the superclass has uses until it is called, and throws until it is called, as its type says", () => {
  expect(["uses" in ThreeBase, "throws" in ThreeBase, "uses" in OneBase, "throws" in OneBase]).toEqual([true, true, false, true]);
});

type OneBaseInstance = InstanceType<typeof OneBase>;
type OneDependencies = { readonly TWO: ITwo; readonly three: IThree };
type FinalThingEffect = ReturnType<typeof effunct<ITwo["FinalThing"]>>;

export type PublicTypes = [
  Expect<Equal<typeof modules, { one: Service<Module.one, IOne>; three: Service<Module.three, IThree> }>>,
  Expect<Equal<typeof OneImpl.Layer, Layer<Module.one, OtherError, Two | Module.three>>>,
  Expect<Equal<typeof TwoImpl.Layer, Layer<Two, PossibleError, never>>>,
  Expect<Equal<typeof ThreeImpl.Layer, Layer<Module.three, never, never>>>,
  Expect<Equal<OneBaseInstance["dependencies"], OneDependencies>>,
  Expect<Equal<OneBaseInstance["context"], Context<Two | Module.three>>>,
  Expect<
    Equal<OneBaseInstance["getDependency"], <Dependency extends typeof Two | Service<Module.three, IThree>>(dependency: Dependency) => Dependency["Service"]>
  >,
  Expect<Equal<keyof OneBaseInstance, "getDependency" | "dependencies" | "context">>,
  Expect<Equal<keyof InstanceType<typeof ThreeBase>, never>>,
  // ConstructorParameters and Parameters read the last signature: the constructor's with the initializer, and mockLayer's
  // with partialImpl, its Name read at its constraint.
  Expect<Equal<ConstructorParameters<typeof ThreeBase>, [initializer: () => fn.Return<void, never, never>]>>,
  Expect<Equal<ConstructorParameters<typeof OneBase>, [initializer: () => fn.Return<OneDependencies, never, Two | Module.three>]>>,
  Expect<Equal<ConstructorParameters<typeof OneImpl>, []>>,
  Expect<Equal<Parameters<typeof ThreeImpl.mockLayer>["length"], 1>>,
  Expect<Equal<ReturnType<typeof ThreeImpl.mockLayer>, Layer<Module.three, never, never>>>,
  Expect<Equal<keyof Parameters<typeof OneImpl.mockLayer>[0], keyof IOne>>,
  Expect<Equal<Parameters<typeof OneImpl.mockLayer<"DoThing">>, [partialImpl: Pick<IOne, "DoThing">]>>,
  Expect<Equal<"uses" extends keyof typeof ThreeBase ? true : false, true>>,
  Expect<Equal<"throws" extends keyof typeof ThreeBase ? true : false, true>>,
  Expect<Equal<"uses" extends keyof typeof OneBase ? true : false, false>>,
  Expect<Equal<"throws" extends keyof typeof OneBase ? true : false, true>>,
  Expect<Equal<"throws" extends keyof typeof TwoImpl ? true : false, false>>,
  Expect<Equal<Initialize<typeof OneImpl>, fn.Return<OneDependencies, OtherError, Two | Module.three>>>,
  Expect<Equal<Initialize<typeof ThreeImpl>, fn.Return<void, never, never>>>,
  Expect<Equal<Parameters<FinalThingEffect>, [shouldError: boolean]>>,
  Expect<Equal<ReturnType<FinalThingEffect>, Effect<string, PossibleError, never>>>,
  Expect<Equal<EffectGen<string, PossibleError, Two>, fn.Return<string, PossibleError, Two>>>,
];
