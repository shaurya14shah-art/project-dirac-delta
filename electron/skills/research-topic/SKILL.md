---
name: research-topic
description: Look something up on the web and say what you found, in your own words
when: the user asks you to research, look up, find out about, or check on anything
---
1. desktop_browser_navigate to `https://duckduckgo.com/html/?q=<topic>` (URL-encode the topic).
   That page is offscreen — the user sees nothing, so never call this to "show" them a result.
2. desktop_browser_read. Pick the two or three most credible-looking results.
3. Navigate to each and read it. Stop as soon as you can answer; three pages is usually plenty.
4. Say the answer in two or three plain sentences. Your reply is read aloud, so no bullet
   lists, no headings, no URLs spelled out character by character.
5. If they will want the page itself, call desktop_open_url so it opens in their own browser,
   and tell them you have done that.

Never report what a page "probably" says. If reading failed, say so and try a different source.
