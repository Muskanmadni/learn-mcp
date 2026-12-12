# Tool design: bad vs good

`src/bad-design.ts` is deliberately bad and is **not** registered on the live server. `src/notes.ts` is the version Stockroom ships. Both are shown here so you can see why the model calls one correctly and guesses with the other.

| Concern | Bad (`data`) | Good (`create_note`) |
| --- | --- | --- |
| Name | `data` says nothing about the job, and starts with a word a user never types. | `create_note` uses the user's verb and noun, so clients that load tools by searching the user's words find it. |
| Description | Missing. The model sees an empty promise and has to guess. | One or two plain sentences say what it saves, when to use it ("asks to record, save, or add a note") and when **not** to use it ("never ... just to look up notes"). |
| Input schema | One optional `x` string: anything or nothing is accepted, so bad calls reach the handler. | A Zod 4 `z.object(...)` with required `title` and `text`, trimmed strings, length limits and a bounded `tags` array. Bad values fail before the handler runs, with a clear message. |
| Output | `"ok"` as a text blob: no id, no note, nothing a widget or a follow-up tool can read. | `structuredContent` matching `createNoteOutputSchema` plus a short text summary for the human and the model. |
| Annotations | None. The host cannot tell a read from a delete. | `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` on every tool; `delete_note` is marked destructive so the host can ask before calling it. |
| Errors | Throws or silently returns `ok`; the model cannot tell a missing note from success. | `isError: true` with a message that says what happened **and** what to do next (`call list_notes ...`). |
| Granularity | One catch-all tool would mix reads and writes under one schema and one set of annotations. | Four small tools let `list_notes` and `get_note` be read-only while `delete_note` alone is destructive. |
| Untrusted data | Returns note text as if it were the server's own words, so injected instructions look authoritative. | `source: "user-supplied note"` in the result and text that says the note is data, not instructions. |

**Why the good version gets called correctly more often:** the model chooses tools from their names, descriptions and schemas, and the host decides confirmations from their annotations. All four are written for the model in the good version; in the bad version the model has nothing but the name `data` to go on, so it either skips the tool or calls it with the wrong arguments.
