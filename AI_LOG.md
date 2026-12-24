# AI Log

Real mistakes made by AI tools during the build: what was asked, what went wrong, how it was caught and how it was fixed.

| # | When | What was asked | What went wrong | How it was caught | Fix |
|---|---|---|---|---|---|
| 1 | 24 Dec, Task 4 | Remove phone numbers and `@handles` from posts | The first `redact()` missed a handle written directly after a phone number, because it expected a space or line start before `@`. The seller's handle would have been stored | A unit test copied from how a real shop channel writes contacts failed | `@` is matched anywhere, after emails are removed |
| 2 | 24 Dec, Task 6 | Make CPU names consistent | "Core™i5-6th Gen" became `corei5-6th gen`, because the ™ was deleted instead of replaced by a space. The same laptop would have had two product keys | A unit test using the spelling from a real post failed | ™, ® and (TM) become spaces first |
