import {
  type Effect,
  fn,
  gen,
  dieMessage,
  type Service,
  type Key,
  isService,
  makeService,
  type Context,
  emptyContext,
  addToContext,
  type UnionToIntersection,
  type Simplify,
  type Layer,
  layerFromEffect,
  layerFromImpl,
  type Option,
  none,
  isNone,
  some,
  isObject,
  type ServiceClass,
} from "./effect";

/**
 * A service of any identifier and shape: what `implementing` and `.uses` take. A `Service` both takes and returns its
 * shape, so no `Service<…>` accepts every service. This asks for a key with a service's own two methods, and never says
 * what they take, so a plain `Key` is still refused.
 */
interface AnyService extends Key<unknown, unknown> {
  readonly of: (self: never) => unknown;
  readonly context: (self: never) => unknown;
}

type ExtractDependenciesObject<Services extends readonly Key<unknown, unknown>[]> = Services extends readonly []
  ? Record<string, never>
  : Simplify<
      UnionToIntersection<
        {
          [K in keyof Services]: Services[K] extends Service<infer Id extends string, infer Interface>
            ? { readonly [P in Id]: Interface }
            : Services[K] extends ServiceClass<infer _Self, infer Id, infer Interface>
              ? { readonly [P in Id]: Interface }
              : never;
        }[number]
      >
    >;

type ExtractContext<Services extends readonly Key<unknown, unknown>[]> = Services[number]["Identifier"];

type GeneratedEffect<EffectGenerator> = EffectGenerator extends fn.Return<infer A, infer E, infer R> ? Effect<A, E, R> : never;

export function effunct<EffectGeneratorFn extends (...args: never) => fn.Return<unknown, unknown, unknown>>(
  generatorFn: EffectGeneratorFn,
): EffectGeneratorFn extends (...args: infer Args) => infer EffectGenerator ? (...args: Args) => GeneratedEffect<EffectGenerator> : never;
// `fn` infers from the constraint of a type parameter, never from the parameter itself, so the compiler can't relate what
// it returns to the parameters and the generator of the function given. caller-contract.test.ts pins the public type
// (FinalThingEffect), and the tests that yield or pipe what effunct returns check that it is the effect.
export function effunct(generatorFn: (...args: never) => fn.Return<unknown, unknown, unknown>): unknown {
  return fn(generatorFn.name)(generatorFn);
}

type ModuleImplInstance<MaybeDependencies extends Maybe<Key<unknown, unknown>[]> = None> = MaybeDependencies extends None
  ? object
  : {
      readonly getDependency: <Dependency extends ExtractMaybeVal<MaybeDependencies>[number]>(dependency: Dependency) => Dependency["Service"];
      readonly dependencies: ExtractDependenciesObject<ExtractMaybeVal<MaybeDependencies>>;
      readonly context: Context<ExtractContext<ExtractMaybeVal<MaybeDependencies>>>;
    };

export enum EffectiveModulesErrorReason {
  ContextNotInitialized = "ContextNotInitialized",
  DependenciesNotInitialized = "DependenciesNotInitialized",
  TryingToInstantiateSuperclass = "TryingToInstantiateSuperclass",
  TryingToCreateModuleDependingOnItself = "TryingToCreateModuleDependingOnItself",
  CustomInitializerMissingDependencies = "CustomInitializedMissingDependencies",
  PassedNothingToUses = "PassedNothingToUses",
  PassedNonTagToUses = "PassedNonTagToUses",
  PassedNonTagToImplementing = "PassedNonTagToImplementing",
  PassedNonStringEnumToInterfaces = "PassedNonStringEnumToInterfaces",
}

export class EffectiveModulesError extends Error {
  constructor(
    public readonly reason: EffectiveModulesErrorReason,
    reasonMessage: string,
  ) {
    super(`Module construction failure. ${reasonMessage}`);
  }
}

/** What a module's layer resolved for it: the dependencies, by key, and a context holding them. */
interface ResolvedDependencies {
  readonly dependencies: Readonly<Record<PropertyKey, unknown>>;
  readonly context: Context<never>;
}

/** Runs while a module's layer is built, and returns its dependencies by key. */
type Initializer = () => fn.Return<unknown, unknown, unknown>;

/** Binds each method of the instance's own class to it, so a method can be passed around without its instance. */
function bindMethods(instance: object): void {
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(instance))) {
    const member: unknown = Reflect.get(instance, name);
    if (typeof member === "function" && name !== "constructor") {
      const boundMember: unknown = member.bind(instance);
      Object.assign(instance, { [name]: boundMember });
    }
  }
}

/**
 * The superclass `implementing`, `.uses` and `.throws` return. Its types are loose on purpose: `implementing` gives
 * it the exact public type, `ModuleSuperClass`, which no runtime class can be checked against.
 */
function createModule(module: Key<unknown, unknown>, dependencies: ReadonlyArray<Key<unknown, unknown>>, throwsSet: boolean) {
  function* resolveFromLayer(): fn.Return<Readonly<Record<string, unknown>>, never, unknown> {
    const resolved: Record<string, unknown> = {};
    for (const dependency of dependencies) {
      resolved[dependency.key] = yield* dependency;
    }
    return resolved;
  }

  function resolve(provided: unknown): ResolvedDependencies {
    const providedDependencies: Readonly<Record<PropertyKey, unknown>> = isObject(provided) ? provided : {};
    for (const dependency of dependencies) {
      if (!(dependency.key in providedDependencies)) {
        throw new EffectiveModulesError(
          EffectiveModulesErrorReason.CustomInitializerMissingDependencies,
          `Module ${module.key} supposedly uses ${dependency.key}, but initializer provides no implementation for this`,
        );
      }
    }
    return {
      dependencies: providedDependencies,
      context: dependencies.reduce<Context<never>>(
        (context, dependency) => addToContext(context, dependency, providedDependencies[dependency.key]),
        emptyContext(),
      ),
    };
  }

  class Module {
    protected maybeResolved: Option<ResolvedDependencies> = none();
    constructor(private readonly initializer: Initializer = resolveFromLayer) {
      if (new.target === Superclass) {
        throw new EffectiveModulesError(
          EffectiveModulesErrorReason.TryingToInstantiateSuperclass,
          `You must extend the module superclass. You cannot initialize it directly.`,
        );
      }
    }
    static get Layer(): Layer<unknown, unknown, unknown> {
      const construct = () => new this();
      return layerFromEffect(
        module,
        gen(function* () {
          const instance = construct();
          const provided = yield* instance.initializer();
          if (dependencies.length > 0) {
            instance.maybeResolved = some(resolve(provided));
          }
          bindMethods(instance);
          return instance;
        }),
      );
    }
    static mockLayer(partialImpl: object = {}): Layer<unknown> {
      const impl = new Proxy(partialImpl, {
        get(target, prop, receiver) {
          if (prop in receiver) {
            return Reflect.get(target, prop, receiver);
          }
          return fn(function* () {
            return yield* dieMessage(`Property ${prop.toString()} not implemented on mock for ${module.key}`);
          });
        },
      });
      return layerFromImpl(module, impl);
    }
  }

  // Only a module that uses something has these, as its public type says.
  class ModuleWithDependencies extends Module {
    get context(): Context<never> {
      if (isNone(this.maybeResolved))
        throw new EffectiveModulesError(
          EffectiveModulesErrorReason.ContextNotInitialized,
          "Context not initialized. Initialization must be done via Layer construction.",
        );
      return this.maybeResolved.value.context;
    }
    get dependencies(): Readonly<Record<PropertyKey, unknown>> {
      if (isNone(this.maybeResolved))
        throw new EffectiveModulesError(
          EffectiveModulesErrorReason.DependenciesNotInitialized,
          "Dependencies not initialized. Initialization must be done via Layer construction.",
        );
      return this.maybeResolved.value.dependencies;
    }
    get getDependency(): (dependency: Key<unknown, unknown>) => unknown {
      const resolvedDependencies = this.dependencies;
      return (dependency) => resolvedDependencies[dependency.key];
    }
  }

  function uses(...usedDependencies: ReadonlyArray<Key<unknown, unknown>>) {
    if (usedDependencies.length === 0) {
      throw new EffectiveModulesError(EffectiveModulesErrorReason.PassedNothingToUses, `Cannot pass 0 dependencies to uses helper`);
    }
    // Ensure that each thing passed in as an actual context tag
    for (const dependency of usedDependencies) {
      if (dependency.key === module.key) {
        throw new EffectiveModulesError(
          EffectiveModulesErrorReason.TryingToCreateModuleDependingOnItself,
          `Trying to create module depending on itself: ${module.key}`,
        );
      }
      if (!isService(dependency)) {
        throw new EffectiveModulesError(EffectiveModulesErrorReason.PassedNonTagToUses, `Detected non-tag passed into uses: ${dependency.key}`);
      }
    }
    return createModule(module, usedDependencies, throwsSet);
  }

  const Superclass = dependencies.length === 0 ? Module : ModuleWithDependencies;
  // One call names every dependency, and one call every error, so a second `uses` or `throws` is not offered.
  if (dependencies.length === 0) {
    Object.defineProperty(Superclass, "uses", { configurable: true, value: uses });
  }
  if (!throwsSet) {
    Object.defineProperty(Superclass, "throws", { configurable: true, value: () => createModule(module, dependencies, true) });
  }
  return Superclass;
}

type ExtractMaybeVal<M extends Maybe<unknown>> = M extends Some<infer T> ? T : never;
type None = { has: false };
type Some<T> = { has: true; type: T };
type Maybe<T> = None | Some<T>;

type CustomInitializerReturn<MaybeRequirements extends Maybe<Key<unknown, unknown>[]> = None, MaybeError extends Maybe<unknown> = None> = fn.Return<
  MaybeRequirements extends None ? void : ExtractDependenciesObject<ExtractMaybeVal<MaybeRequirements>>,
  MaybeError extends None ? never : ExtractMaybeVal<MaybeError>,
  MaybeRequirements extends None ? never : ExtractContext<ExtractMaybeVal<MaybeRequirements>>
>;

type ModuleSuperClassConstructor<
  Module extends Key<unknown, unknown>,
  MaybeRequirements extends Maybe<Key<unknown, unknown>[]> = None,
  MaybeError extends Maybe<unknown> = None,
> =
  // A subclass calls `super()` or `super(initializer)`. The signature with the initializer is last, so that it is the one
  // `ConstructorParameters` reads.
  (abstract new () => ModuleImplInstance<MaybeRequirements>) &
    (abstract new (initializer: () => CustomInitializerReturn<MaybeRequirements, MaybeError>) => ModuleImplInstance<MaybeRequirements>) & {
      Layer: Layer<
        Module["Identifier"],
        MaybeError extends None ? never : ExtractMaybeVal<MaybeError>,
        MaybeRequirements extends None ? never : ExtractContext<ExtractMaybeVal<MaybeRequirements>>
      >;
      /**
       * Similar to Effect platform's [layerNoOp](https://effect.website/docs/platform/file-system/) method, where all
       * members are methods which return a die by default unless overwritten by the provided partial impl.
       * The layerNoOp for the platform services are hand-written whereas this method uses a Proxy for each member as
       * the module shape cannot be known at runtime. The implementation provided by mockLayer assumes all instance members
       * are functions which return an effect. If that's not the case make sure to explicitly mock that behavior.
       */
      mockLayer(): Layer<Module["Identifier"], never, never>;
      /**
       * The same, with the members `partialImpl` gives implemented as given. `Name` is inferred from its keys, as React
       * types `setState`, so each method's parameters are typed from the module, and a member the module lacks is refused.
       */
      mockLayer<Name extends keyof Module["Service"]>(partialImpl: Pick<Module["Service"], Name>): Layer<Module["Identifier"], never, never>;
    };

type ModuleSuperClass<
  Module extends Key<unknown, unknown>,
  MaybeDependencies extends Maybe<Key<unknown, unknown>[]> = None,
  MaybeError extends Maybe<unknown> = None,
> = ModuleSuperClassConstructor<Module, MaybeDependencies, MaybeError> &
  (MaybeDependencies extends None
    ? {
        uses: <FirstDependency extends AnyService, OtherDependencies extends AnyService[] = []>(
          // Require at least one dependency if uses is invoked, also prevent inputs from being same as Module
          first: FirstDependency & (FirstDependency extends Module ? never : FirstDependency),
          ...others: {
            [K in keyof OtherDependencies]: OtherDependencies[K] extends Module ? never : OtherDependencies[K];
          }
        ) => ModuleSuperClass<Module, Some<[FirstDependency, ...OtherDependencies]>, MaybeError>;
      }
    : unknown) &
  (MaybeError extends None ? { throws: <Error = never>() => ModuleSuperClass<Module, MaybeDependencies, Some<Error>> } : unknown);

export function implementing<Module extends AnyService>(module: Module): ModuleSuperClass<Module>;
// No runtime class can be checked against ModuleSuperClass, a type computed from the module and from what `.uses` and
// `.throws` are given. caller-contract.test.ts pins that type (PublicTypes), and the tests in both test files build and
// run modules through it.
export function implementing(module: Key<unknown, unknown>): object {
  if (!isService(module)) {
    throw new EffectiveModulesError(EffectiveModulesErrorReason.PassedNonTagToImplementing, `Detected non-tag passed into Implementing: ${module.key}`);
  }
  return createModule(module, [], false);
}

type StringEnum<Enum extends string> = { [key in Enum]: key };

export function interfaces<ModuleKeysEnum extends string, Interfaces extends { [moduleKey in ModuleKeysEnum]: unknown }>(
  moduleKeysEnum: StringEnum<ModuleKeysEnum>,
): { [moduleKey in ModuleKeysEnum]: Service<moduleKey, Interfaces[moduleKey]> };
// Object.fromEntries returns a record keyed by any string, which the compiler can't relate to the enum's own keys or to
// the interface each one names. caller-contract.test.ts pins the type (`typeof modules`), and every test that yields a
// module from `modules` checks the tag each key holds.
export function interfaces(moduleKeysEnum: Readonly<Record<string, string>>): object {
  // Verify input integrity
  for (const [k, v] of Object.entries(moduleKeysEnum)) {
    if (k !== v) {
      throw new EffectiveModulesError(EffectiveModulesErrorReason.PassedNonStringEnumToInterfaces, `In module keys enum, key '${k}' not equal to value '${v}'`);
    }
  }
  return Object.fromEntries(Object.keys(moduleKeysEnum).map((k) => [k, makeService(k)]));
}

export type Initialize<Module extends { Layer: Layer<never, unknown, unknown>; new (): object }> =
  Module["Layer"] extends Layer<never, infer Error, infer Requirements>
    ? InstanceType<Module> extends { dependencies: unknown }
      ? fn.Return<InstanceType<Module>["dependencies"], Error, Requirements>
      : fn.Return<void, Error, Requirements>
    : never;

export type EffectGen<A, E = never, R = never> = fn.Return<A, E, R>;
