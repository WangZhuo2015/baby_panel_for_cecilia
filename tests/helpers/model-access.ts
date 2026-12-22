import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformSync } from "esbuild";

export const testModelOwner: string = "test_model_owner";

// Run the production predicate with an isolated test username in route fixtures.
// The unmodified predicate is also tested separately, without creating a user.
const source = readFileSync(new URL("../../lib/llm-access.ts", import.meta.url), "utf8");
const ownerLiteral = '"wangzhuo"';
if (source.split(ownerLiteral).length !== 2) throw new Error("Expected one model settings owner literal");
const code = transformSync(source.replace(ownerLiteral, JSON.stringify(testModelOwner)), { loader: "ts", format: "cjs" }).code;
const testModule = { exports: {} as typeof import("../../lib/llm-access") };
vm.runInNewContext(code, { module: testModule, exports: testModule.exports, Response, FormData, URLSearchParams });
export const testModelAccess = testModule.exports;
