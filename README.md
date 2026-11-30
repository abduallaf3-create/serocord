# Serocord

Made by hoj2el.

A small Rust launcher that runs its own private copy of the official Discord desktop app (the official install is never modified) with [Equicord](https://github.com/Equicord/Equicord) and extra plugins from Vencord Arabic (GPL-3.0). Arabic or English UI, multiple accounts side by side, and self-update from GitHub releases.

- `Serocord.exe` – normal start
- `--language` – pick Arabic / English again
- `--profile NAME` – separate account running at the same time (Start menu has "Account 2/3")
- `--restore` – put the original Discord back

## Publishing updates
1. Create a GitHub repo and push this folder.
2. `git tag v1.2.0 && git push --tags`
3. The *Release* workflow builds the installer and publishes it. Installed apps offer the update on next start.

The mod files in `mod/` are prebuilt from Equicord (see `mod/LICENSE-Equicord`, `mod-src/SOURCE.txt`).
