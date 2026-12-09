---
name: daily-brief
description: Give a short spoken briefing — time, weather, battery, and anything waiting
when: the user says good morning, asks for a briefing, a rundown, or "what's happening"
---
Gather in parallel where you can, then say it as one short paragraph.

1. `bash: date "+%A %-d %B, %-I:%M %p"` for the day and time.
2. desktop_weather for current conditions and today's high and low.
3. `bash: pmset -g batt | head -2` — mention the battery only if it is under 30% or charging.
4. desktop_list_downloads — mention only files from the last day, and only if there are any.

Speak it the way a person would: "It's Tuesday afternoon, twenty-eight degrees and clear in
Vadodara, and you're at eighteen percent battery." Two or three sentences. Do not read out a
list of headings, do not include anything that came back empty, and do not apologise for what
you could not find.
