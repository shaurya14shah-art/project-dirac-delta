---
name: take-note
description: Write something down for the user in their notes folder
when: the user says remember this, note that, write this down, or jot something down
---
1. Notes live in ~/Documents/Epsilon Notes, one markdown file per day:
   `bash: date +%Y-%m-%d` gives the filename.
2. read_file it if it exists, then write_file it back with the new entry appended under a
   `## HH:MM` heading. Never overwrite the day's earlier notes.
3. Write what they meant, not a transcript of what they said. If they dictated a list, make it
   a list.
4. Confirm in one short sentence — "Noted." is usually enough. Do not read the note back to
   them unless they ask.
