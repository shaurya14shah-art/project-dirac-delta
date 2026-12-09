---
name: scaffold-project
description: Create a new project on this Mac, write its starting files, and open it
when: the user asks you to start, create, scaffold, or set up a new project or app
---
1. Pick a folder — ~/Projects/<name> unless they said otherwise. list_dir first; if it already
   exists and is not empty, ask before writing into it.
2. write_file the real starting files, not placeholders: the entry point, a package.json or
   equivalent with actual dependencies, a .gitignore, and a README with the run command.
3. `bash: git init` in the folder.
4. If it needs dependencies, desktop_run_in_terminal the install command so the user can watch
   it, and say that is what the window is.
5. desktop_open_in_editor on the folder.
6. Say what you made and the one command that runs it.

Write code that actually runs. A scaffold that errors on first launch is worse than none.
