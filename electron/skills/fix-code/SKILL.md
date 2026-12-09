---
name: fix-code
description: Find and fix a bug in a file on this Mac, then prove the fix works
when: the user asks you to fix, debug, or repair code, or says something is broken or erroring
---
1. Reproduce first. `bash` the failing command and read the real error. Never fix from the
   description alone — the reported symptom and the actual cause are often different files.
2. read_file around the error. glob or grep to find the other places the same mistake was made.
3. edit_file the smallest change that fixes the cause. Match the surrounding style.
4. Run it again. If it still fails, read the new error and keep going; do not hand back a fix
   you have not seen work.
5. Say what was wrong and what you changed, in one or two sentences.

If the fix needs a decision only the user can make, make the safe change, then tell them what
you assumed.
