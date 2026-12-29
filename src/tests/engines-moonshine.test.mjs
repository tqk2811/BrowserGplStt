import assert from "node:assert/strict";
import { test } from "node:test";
import { readTar } from "../scripts/moonshine-release.mjs";

const NativeFunction = globalThis.Function;
await import("../public/engines/embind-no-eval.js");
const EvalFreeFunction = globalThis.Function;
globalThis.Function = NativeFunction;

/** Source text as embind's createJsInvoker writes it. */
const METHOD_BODY = `return function (arg0,arg1) {
var destructors = [];
var thisWired = classParam['toWireType'](destructors, this);
var arg0Wired = argType0['toWireType'](destructors, arg0);
var arg1Wired = argType1['toWireType'](destructors, arg1);
var rv = invoker(fn,thisWired,arg0Wired,arg1Wired);
runDestructors(destructors);
var ret = retType['fromWireType'](rv);
return ret;
}
`;
const FUNCTION_BODY = `return function (arg0) {
var arg0Wired = argType0['toWireType'](null, arg0);
invoker(fn,arg0Wired);
arg0Wired_dtor(arg0Wired);
}
`;

function callBoth(names, body, makeValues, use) {
    return [NativeFunction, EvalFreeFunction].map((Constructor) => {
        const log = [];
        const result = use(new Constructor(...names, body)(...makeValues(log)));
        return { result, log };
    });
}

const type = (name, log) => ({
    toWireType: (destructors, value) => (log.push([name, value, destructors !== null]), destructors?.push(name), `<${name}>`),
    fromWireType: (value) => `js:${value}`,
});

test("embind: a method wrapper behaves like the compiled one", () => {
    const names = ["humanName", "throwBindingError", "invoker", "fn", "runDestructors", "retType", "classParam", "argType0", "argType1"];
    const [compiled, built] = callBoth(names, METHOD_BODY, (log) => [
        "m", null, (...args) => (log.push(["invoke", ...args]), "rv"), "fn", (list) => log.push(["destroy", ...list]),
        type("ret", log), type("this", log), type("a", log), type("b", log),
    ], (method) => method.call({}, 1, 2));
    assert.deepEqual(built, compiled);
    assert.equal(built.result, "js:rv");
});

test("embind: a void function wrapper runs its argument destructors", () => {
    const names = ["humanName", "throwBindingError", "invoker", "fn", "runDestructors", "retType", "classParam", "argType0", "arg0Wired_dtor"];
    const [compiled, built] = callBoth(names, FUNCTION_BODY, (log) => [
        "f", null, (...args) => log.push(["invoke", ...args]), "fn", null, type("void", log), null, type("a", log), (value) => log.push(["dtor", value]),
    ], (call) => call(1));
    assert.deepEqual(built, compiled);
});

for (const [invoker, args] of [["func.call", "obj, arg0, arg1"], ["func.call", "arg0, arg1"], ["new func", "arg0, arg1"]]) {
    test(`embind: a method caller with ${invoker}(${args}) reads packed arguments`, () => {
        const body = `return function (obj, func, destructorsRef, args) {
  var arg0 = argType0.readValueFromPointer(args);
  var arg1 = argType1.readValueFromPointer(args+8);
  var rv = ${invoker}(${args});
  return emval_returnValue(retType, destructorsRef, rv);
};
`;
        const names = ["retType", "argType0", "argType1", "emval_returnValue"];
        const reader = { argPackAdvance: 8, readValueFromPointer: (pointer) => pointer };
        const [compiled, built] = callBoth(names, body, () => [
            "ret", reader, reader, (retType, ref, value) => [retType, ref, JSON.stringify(value)],
        ], (caller) => caller({ me: 1 }, function target(...values) { return { values, me: this?.me }; }, "ref", 100));
        assert.deepEqual(built, compiled);
    });
}

test("embind: other sources and instanceof keep working", () => {
    assert.equal(new EvalFreeFunction("a", "return a + 1")(1), 2);
    assert.ok((() => {}) instanceof EvalFreeFunction);
});

test("tar: plain files are read, other entries skipped", () => {
    const entry = (name, content, kind) => {
        const header = Buffer.alloc(512);
        header.write(name, 0, "latin1");
        header.write(content.length.toString(8).padStart(11, "0"), 124, "latin1");
        header.write(kind, 156, "latin1");
        return Buffer.concat([header, Buffer.from(content), Buffer.alloc((512 - (content.length % 512)) % 512)]);
    };
    const tar = Buffer.concat([entry("dist/", "", "5"), entry("PaxHeader/a", "20 mtime=1", "x"), entry("dist/a.js", "x".repeat(600), "0"), entry("dist/b.js", "b", "0"), Buffer.alloc(1024)]);
    assert.deepEqual([...readTar(tar)].map(([name, data]) => [name, data.length]), [["dist/a.js", 600], ["dist/b.js", 1]]);
});
