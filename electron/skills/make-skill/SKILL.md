---
name: make-skill
description: Write and save a new skill so a procedure can be repeated later
when: the user asks you to learn, remember how to do something, save this as a skill, or
      teach you a routine
---
1. Work out what the procedure actually is. If you have just done the task, the steps you took
   ARE the skill — write those, including the checks that caught mistakes.
2. Call skill_create with:
   - name: short, hyphenated, verb-first — `deploy-site`, not `deployment`
   - description: one line, plain, saying what it does. This is the only part that costs tokens
     on every future turn, so it must earn its place. Say what it does, not that it exists.
   - when: the words the user would actually say to trigger it
   - body: numbered steps naming the real tools, plus what to verify before claiming success
3. Write for a version of yourself with no memory of this conversation. Name paths and tools
   explicitly; "the usual folder" means nothing next week.
4. Confirm in one sentence, and say it is available now.

Editing an existing skill is the same call with the same name — it replaces it. A built-in
skill you rewrite is shadowed by your copy, never destroyed.
