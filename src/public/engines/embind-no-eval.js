/**
 * The stock moonshine.mjs is linked with Emscripten's dynamic execution: embind writes the source of small call
 * wrappers and compiles them with `new Function`, which the page's CSP forbids. This replaces the Function constructor
 * of the worker with one that recognises those two wrappers and builds the same thing from closures, as Emscripten
 * itself does with -sDYNAMIC_EXECUTION=0. Any other source still goes to the real constructor. Takes effect on import.
 */

/** Mirrors createJsInvoker: a JS function or method that converts arguments, calls C++ and converts the result. */
function buildInvoker(names, body) {
    const isMethod = body.includes("var thisWired =");
    const usesStack = body.includes("var destructors = []");
    const returns = body.includes("return ret;");
    const argCount = names.filter((name) => /^argType\d+$/.test(name)).length;
    return (...values) => {
        const bound = Object.fromEntries(names.map((name, i) => [name, values[i]]));
        const { invoker, fn, runDestructors, retType, classParam } = bound;
        return function (...args) {
            const destructors = usesStack ? [] : null;
            const wired = {};
            if (isMethod) {
                wired.thisWired = classParam.toWireType(destructors, this);
            }
            for (let i = 0; i < argCount; i++) {
                wired[`arg${i}Wired`] = bound[`argType${i}`].toWireType(destructors, args[i]);
            }
            const result = invoker(fn, ...Object.values(wired));
            if (usesStack) {
                runDestructors(destructors);
            } else {
                for (const [name, value] of Object.entries(wired)) {
                    bound[`${name}_dtor`]?.(value);
                }
            }
            return returns ? retType.fromWireType(result) : undefined;
        };
    };
}

/** Mirrors __emval_get_method_caller: C++ calling a JS function with arguments packed in memory. */
function buildMethodCaller(names, body) {
    const construct = body.includes("= new func(");
    const passesObject = body.includes("func.call(obj");
    return (retType, ...values) => {
        const types = values.filter((_, i) => /^argType\d+$/.test(names[i + 1]));
        const returnValue = values[names.indexOf("emval_returnValue") - 1];
        return (obj, func, destructorsRef, args) => {
            let offset = 0;
            const converted = types.map((type) => {
                const value = type.readValueFromPointer(args + offset);
                offset += type.argPackAdvance;
                return value;
            });
            const result = construct ? new func(...converted) : passesObject ? func.call(obj, ...converted) : func.call(...converted);
            return returnValue ? returnValue(retType, destructorsRef, result) : undefined;
        };
    };
}

const NativeFunction = globalThis.Function;

function EvalFreeFunction(...parameters) {
    const body = String(parameters.at(-1) ?? "");
    const names = parameters.slice(0, -1);
    if (names[0] === "humanName" && body.startsWith("return function (")) {
        return buildInvoker(names, body);
    }
    if (names[0] === "retType" && body.startsWith("return function (obj, func, destructorsRef, args)")) {
        return buildMethodCaller(names, body);
    }
    return new NativeFunction(...parameters);
}

// Keeps `x instanceof Function` true for ordinary functions.
EvalFreeFunction.prototype = NativeFunction.prototype;
globalThis.Function = EvalFreeFunction;
