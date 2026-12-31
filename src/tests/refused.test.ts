import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Calls that must not compile. A type can only refuse a call by an error, so each case is a file of its own, compiled
// with the package's tsconfig.json, and the codes of the errors in each file are compared. `accepted` holds the same kinds
// of call written correctly, and no file may have an error that is not its own, so a case can't pass by failing for
// another reason, such as an import that no longer resolves.

const sourceRoot = join(import.meta.dir, "..");
const packageRoot = join(sourceRoot, "..");
const from = (path: string): string => JSON.stringify(join(sourceRoot, path));

interface Case {
  readonly name: string;
  readonly source: ReadonlyArray<string>;
}

const cases: ReadonlyArray<Case> = [
  {
    name: "accepted",
    source: [
      `import { effunct, implementing, interfaces } from ${from("index")};`,
      `import { Module, modules } from ${from("tests/modules")};`,
      `import { OneImpl } from ${from("tests/modules/one/impl")};`,
      `import { Two } from ${from("tests/modules/two/interface")};`,
      `import type { IOne } from ${from("tests/modules/one/interface")};`,
      `import type { IThree } from ${from("tests/modules/three/interface")};`,
      `export const mockedWithNothing = OneImpl.mockLayer();`,
      `export const mockedWithNoMember = OneImpl.mockLayer({});`,
      `export const mockedWithOneMember = OneImpl.mockLayer({ *OtherThing(argTwo) { argTwo.toUpperCase(); } });`,
      `export class WithoutConstructor extends implementing(modules.three) { *hello() { return "world" as const; } }`,
      `export class WithoutInitializer extends implementing(modules.three) { constructor() { super(); } }`,
      `export class WithInitializer extends implementing(modules.one).uses(Two) {`,
      `  constructor() { super(function* () { return { TWO: yield* Two }; }); }`,
      `}`,
      `export const generated = effunct(function* (shouldError: boolean) { return shouldError; })(true);`,
      `export const tags = interfaces<Module, { one: IOne; three: IThree }>(Module);`,
    ],
  },
  {
    name: "mockLayer-unknown-member",
    source: [`import { OneImpl } from ${from("tests/modules/one/impl")};`, `export const mocked = OneImpl.mockLayer({ *Unknown() {} });`],
  },
  {
    name: "mockLayer-known-and-unknown-member",
    source: [`import { OneImpl } from ${from("tests/modules/one/impl")};`, `export const mocked = OneImpl.mockLayer({ *OtherThing() {}, *Unknown() {} });`],
  },
  {
    name: "mockLayer-wrong-parameter",
    source: [
      `import { OneImpl } from ${from("tests/modules/one/impl")};`,
      `export const mocked = OneImpl.mockLayer({ *OtherThing(argTwo: number) { argTwo.toFixed(); } });`,
    ],
  },
  {
    name: "mockLayer-wrong-result",
    source: [
      `import { OneImpl } from ${from("tests/modules/one/impl")};`,
      `export const mocked = OneImpl.mockLayer({ *DoThing() { return { hello: "moon" }; } });`,
    ],
  },
  {
    name: "constructor-initializer-missing-dependency",
    source: [
      `import { implementing } from ${from("index")};`,
      `import { modules } from ${from("tests/modules")};`,
      `import { Two } from ${from("tests/modules/two/interface")};`,
      `export class Missing extends implementing(modules.one).uses(Two, modules.three) {`,
      `  constructor() { super(function* () { return { TWO: yield* Two }; }); }`,
      `}`,
    ],
  },
  {
    name: "constructor-initializer-undeclared-error",
    source: [
      `import { implementing } from ${from("index")};`,
      `import { modules } from ${from("tests/modules")};`,
      `import { PossibleError } from ${from("tests/errors")};`,
      `export class Throwing extends implementing(modules.three) {`,
      `  constructor() { super(function* () { return yield* new PossibleError(); }); }`,
      `}`,
    ],
  },
  {
    name: "constructor-two-arguments",
    source: [
      `import { implementing } from ${from("index")};`,
      `import { modules } from ${from("tests/modules")};`,
      `export class TwoInitializers extends implementing(modules.three) {`,
      `  constructor() { super(function* () {}, function* () {}); }`,
      `}`,
    ],
  },
  {
    name: "effunct-not-a-generator",
    source: [`import { effunct } from ${from("index")};`, `export const generated = effunct((shouldError: boolean) => shouldError);`],
  },
  {
    name: "effunct-wrong-argument",
    source: [`import { effunct } from ${from("index")};`, `export const generated = effunct(function* (shouldError: boolean) { return shouldError; })("yes");`],
  },
  {
    name: "implementing-not-a-tag",
    source: [`import { implementing } from ${from("index")};`, `export const Base = implementing("one");`],
  },
  {
    name: "implementing-key-that-is-no-service",
    source: [
      `import { implementing } from ${from("index")};`,
      `import type { Key } from ${from("effect")};`,
      `declare const key: Key<"one", { readonly name: string }>;`,
      `export const Base = implementing(key);`,
    ],
  },
  {
    name: "uses-key-that-is-no-service",
    source: [
      `import { implementing } from ${from("index")};`,
      `import type { Key } from ${from("effect")};`,
      `import { modules } from ${from("tests/modules")};`,
      `import { Two } from ${from("tests/modules/two/interface")};`,
      `declare const key: Key<"one", { readonly name: string }>;`,
      `export const First = implementing(modules.three).uses(key);`,
      `export const Second = implementing(modules.three).uses(Two, key);`,
    ],
  },
  {
    name: "implementing-uses-itself",
    source: [
      `import { implementing } from ${from("index")};`,
      `import { modules } from ${from("tests/modules")};`,
      `export const Base = implementing(modules.one).uses(modules.one);`,
    ],
  },
  {
    name: "implementing-uses-twice",
    source: [
      `import { implementing } from ${from("index")};`,
      `import { modules } from ${from("tests/modules")};`,
      `import { Two } from ${from("tests/modules/two/interface")};`,
      `export const Base = implementing(modules.three).uses(Two).uses(modules.one);`,
    ],
  },
  {
    name: "interfaces-missing-interface",
    source: [
      `import { interfaces } from ${from("index")};`,
      `import { Module } from ${from("tests/modules")};`,
      `import type { IOne } from ${from("tests/modules/one/interface")};`,
      `export const tags = interfaces<Module, { one: IOne }>(Module);`,
    ],
  },
  {
    name: "interfaces-key-not-its-value",
    source: [`import { interfaces } from ${from("index")};`, `export const tags = interfaces<"one", { one: number }>({ one: "two" });`],
  },
];

const expectedErrorCodes: Readonly<Record<string, ReadonlyArray<string>>> = {
  accepted: [],
  "mockLayer-unknown-member": ["TS2353"],
  "mockLayer-known-and-unknown-member": ["TS2353"],
  "mockLayer-wrong-parameter": ["TS2322"],
  "mockLayer-wrong-result": ["TS2322"],
  "constructor-initializer-missing-dependency": ["TS2345"],
  "constructor-initializer-undeclared-error": ["TS2345"],
  "constructor-two-arguments": ["TS2554"],
  "effunct-not-a-generator": ["TS2345"],
  "effunct-wrong-argument": ["TS2345"],
  "implementing-not-a-tag": ["TS2345"],
  "implementing-key-that-is-no-service": ["TS2379"],
  "uses-key-that-is-no-service": ["TS2379", "TS2379"],
  "implementing-uses-itself": ["TS2345"],
  "implementing-uses-twice": ["TS2339"],
  "interfaces-missing-interface": ["TS2344"],
  "interfaces-key-not-its-value": ["TS2322"],
  "in no case's file": [],
};

/** The code of each error TypeScript printed, by the file it is in, relative to the folder it compiled. */
function errorCodesIn(output: string, isInFile: (line: string) => boolean): ReadonlyArray<string> {
  return output
    .split("\n")
    .filter((line) => line.includes("error TS") && isInFile(line))
    .map((line) => {
      const start = line.indexOf("error TS") + "error ".length;
      return line.slice(start, line.indexOf(":", start));
    });
}

test("calls that break the public types do not compile, each for the reason expected", async () => {
  const folder = mkdtempSync(join(tmpdir(), "effective-modules-refused-"));
  try {
    for (const { name, source } of cases) {
      writeFileSync(join(folder, `${name}.ts`), source.join("\n"));
    }
    writeFileSync(
      join(folder, "tsconfig.json"),
      JSON.stringify({
        extends: join(packageRoot, "tsconfig.json"),
        compilerOptions: { types: [] },
        include: [],
        files: cases.map(({ name }) => `${name}.ts`),
      }),
    );
    const compiler = Bun.spawn([process.execPath, join(packageRoot, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json", "--pretty", "false"], {
      cwd: folder,
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = await new Response(compiler.stdout).text();
    await compiler.exited;
    const isInCase = (line: string) => cases.some(({ name }) => line.startsWith(`${name}.ts(`));
    const errorCodes: Readonly<Record<string, ReadonlyArray<string>>> = {
      ...Object.fromEntries(cases.map(({ name }) => [name, errorCodesIn(output, (line) => line.startsWith(`${name}.ts(`))])),
      "in no case's file": errorCodesIn(output, (line) => !isInCase(line)),
    };
    expect(errorCodes).toEqual(expectedErrorCodes);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 120_000);
