# Embed protocol, version 1

How a page of any origin has `embed.html` transcribe audio. This document is the whole contract: a parent page needs
nothing else from this project, no script, type or helper. Anything not written here is internal and may change at any
time.

## Who may use it

- The parent's origin has to be in `allowedParentOrigins` of `config.json`, compared exactly (scheme, host, port).
- A published site also sends `frame-ancestors` with the same list, so other pages cannot show the frame.
- The frame ignores messages from any window but its parent, and from any other origin.
- The parent should check `event.source`, `event.origin`, `protocol` and `version` of what it receives, and never use
  `"*"` as the target origin.

## Window messages

Each one carries `protocol: "browser-gpl-stt"` and `version: 1`.

**`hello`, frame to parent**, once the frame is ready:

```ts
{ protocol, version, type: "hello", models: Array<{
    id: string,
    label: string,
    license: string,
    approxBytes: number,              // download size
    languages: string[],              // for example ["vi"]
    punctuation: boolean,
    streaming: "native" | "segment",
    requires: string[],               // browser features the model needs
    unavailableReason: string | null, // why this browser cannot run it, for people to read
}> }
```

**`start`, parent to frame**, transferring exactly two `MessagePort`s in this order: `[audioPort, textPort]`:

```ts
{ protocol, version, type: "start", model: string, language: string /* default "vi" */, sampleRate: 16000 }
```

A frame runs one session at a time: a new `start` ends the one before.

## Audio port, parent to frame

`Float32Array`, mono, 16 kHz, samples from -1 to 1. Blocks of 1600 samples (100 ms) work well. Audio sent while the model
is still loading is kept and processed later. Transfer the buffer to avoid a copy.

## Text port, parent to frame

- `{ type: "finish" }`: process what is left, then answer `finished`.
- `{ type: "close" }`: stop now and free the memory. No answer.

## Text port, frame to parent

Each message is `{ type, ...fields }`. Times are in seconds from the start of the session.

| Type | Fields | Meaning |
|---|---|---|
| `progress` | `loaded: number`, `total?: number` | bytes of the model loaded so far |
| `ready` | `info: { backend, threads }`, `loadMs: number` | the model listens |
| `partial` | `text: string`, `start: number` | the whole text of the open sentence, replaces the last `partial` |
| `final` | `id: number`, `text: string`, `start: number`, `end: number` | a closed sentence; the same `id` again replaces it |
| `stats` | `audioSec: number`, `processedSec: number`, `busyMs: number`, `lagSec: number` | about twice a second while audio is processed |
| `finished` | `failed: boolean` | the session is over; `true` when an `error` came before |
| `error` | `message: string` | what went wrong, for people to read |

Audio is never dropped: when the device is too slow, `lagSec` grows. A parent that sends faster than real time should wait
while `lagSec` is large.

## Versions

New optional fields may be added within a version, so ignore fields you do not know. Anything that would break a parent
page gets a new `version`.
