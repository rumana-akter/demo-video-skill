#!/bin/bash
# Double-click in Finder (or run: bash setup-mac.command). One-time setup for the demo video skill.
cd "$(dirname "$0")" || exit 1
echo "Demo video skill: one-time setup"
echo "This installs Node.js, Python and ffmpeg if they are missing, then everything the skill needs."
echo

stop() { echo; echo "$1"; read -r -p "Press Enter to close"; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  command -v brew >/dev/null 2>&1 || stop "Install Homebrew (https://brew.sh) or Node.js 18+ (https://nodejs.org), then run this again."
  brew install node || stop "Could not install Node.js."
fi
if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
  command -v brew >/dev/null 2>&1 || stop "Install Python 3.12 from https://python.org, then run this again."
  brew install python@3.12 || stop "Could not install Python."
fi

node setup.mjs --install-ffmpeg
echo
read -r -p "Press Enter to close"
