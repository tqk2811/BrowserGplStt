// A helper thread of tinyasr.js: the same module on the shared memory, with its own stack and thread-local storage.
// It runs its share of every parallel step and never returns to its event loop; tinyasr.js terminates it.
self.onmessage = ({ data }) => {
    const { module, memory, control, stackTop, tls, spin } = data;
    const wasm = new WebAssembly.Instance(module, {
        env: {
            memory,
            now: () => performance.now() / 1000,
            parallel_for: () => {
                throw new Error("nested parallel step");
            },
        },
    }).exports;
    wasm.__stack_pointer.value = stackTop;
    wasm.__wasm_init_tls(tls);
    self.postMessage("up");
    let seen = 0;
    for (;;) {
        for (let k = 0; Atomics.load(control, 0) === seen; k++) {
            if (k > spin) {
                Atomics.wait(control, 0, seen);
            }
        }
        seen = Atomics.load(control, 0);
        const count = control[1];
        const task = control[4];
        const context = control[5];
        for (;;) {
            const i = Atomics.add(control, 2, 1);
            if (i >= count) {
                break;
            }
            try {
                wasm.tinyasr_web_task(task, context, i);
            } catch {
                Atomics.store(control, 6, 1); // tinyasr.js throws once every helper has reported
                break;
            }
        }
        Atomics.add(control, 3, 1);
        Atomics.notify(control, 3);
    }
};
