# A bad tool and a good one

`src/examples/bad-create-note.ts` and `src/tools/create-note.ts` both try to save a note.

| | Bad: `do_note` | Good: `create_note` | Why it matters |
| --- | --- | --- | --- |
| Name | `do_note` | `create_note` | "Do" could mean read, write or delete. A verb and a noun say which. |
| Description | None | What it does, when to use it, and that each call adds a note | The model chooses tools from this text. |
| Inputs | One free string, `data` | `account`, `type` (a fixed list), `text`, `followUpOn` (a date) | The model knows what to send, and bad calls fail before touching KV. |
| Limits | None | Required fields and length limits | Stops empty or huge notes. |
| Storage | The input is the key | A generated id | The same text overwrites the earlier note, and long text fails as a key. |
| Result | `ok` | The saved note, as text and structured data | The model can confirm what was saved and use its id. |
| Annotations | None | Writes, but destroys nothing | The host can decide when to ask the user. |
| Errors | Thrown as they come | A message saying what to do next | The model can recover. |

The good version should be called correctly more often because each choice the model
has to make is answered by the name, the description or the schema. This is a design
argument: we have not measured the two against each other.
