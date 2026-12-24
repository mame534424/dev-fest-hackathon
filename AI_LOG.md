# AI Log

Real mistakes made by AI tools during the build: what was asked, what went wrong, how it was caught and how it was fixed.

| # | When | What was asked | What went wrong | How it was caught | Fix |
|---|---|---|---|---|---|
| 1 | 24 Dec, Task 4 | Remove phone numbers and `@handles` from posts | The first `redact()` missed a handle written directly after a phone number, because it expected a space or line start before `@`. The seller's handle would have been stored | A unit test copied from how a real shop channel writes contacts failed | `@` is matched anywhere, after emails are removed |
| 2 | 24 Dec, Task 6 | Make CPU names consistent | "Core™i5-6th Gen" became `corei5-6th gen`, because the ™ was deleted instead of replaced by a space. The same laptop would have had two product keys | A unit test using the spelling from a real post failed | ™, ® and (TM) become spaces first |
| 3 | 24 Dec, Task 4 | Remove `@handles` from posts | `redact()` only removed handles starting with a letter, and the check written to look for leftovers made the same assumption, so it reported none. One shop writes a handle that starts with a digit | Reading the redacted posts of a newly added channel by eye | Any `@word` with a letter in it is removed, except prices such as "@45k" |
| 4 | 24 Dec, Task 5 | Ask Gemini for JSON in a fixed shape | The schema had length limits on nested lists. Gemini refused every request with HTTP 400 ("too many states for serving"), so no post could be extracted. All tests passed, because they use a fake model | The first run with a real key | The list limits are left out of the schema we send; the answer is still checked against them |
