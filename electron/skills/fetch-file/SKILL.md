---
name: fetch-file
description: Download something from the web onto this Mac and show the user where it landed
when: the user asks you to download, grab, save, or fetch a file
---
1. If you were given a page rather than a direct link, desktop_browser_navigate and
   desktop_browser_read to find the actual file URL first.
2. desktop_download_file with the URL. Default to ~/Downloads unless they named a folder.
3. Check it arrived and is not a stub: `bash: ls -lh <path>` — an HTML error page saved as a
   .zip is a few hundred bytes, not the download you promised.
4. desktop_reveal_in_finder so they can see it.
5. Say the filename, the size in plain words, and where it is. One sentence.

If the download failed, say what the error was rather than reporting success.
