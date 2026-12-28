#!/usr/bin/env bash
# Produce a synthetic spoken recording. No customer content or external TTS.
set -euo pipefail
mkdir -p "$1"
text="This is a test of the meeting recorder. Our next meeting will be on Monday at nine in the morning. Please bring your blue notebook and a bottle of water."
if command -v espeak-ng > /dev/null ; then
  espeak-ng -v en-us -s 135 --stdout "$text" | ffmpeg -loglevel error -i pipe:0 -ar 16000 -ac 1 -y "$1/Speech.wav"
else
  ffmpeg -loglevel error -f lavfi -i "flite=text=$text:voice=slt" -ar 16000 -ac 1 -y "$1/Speech.wav"
fi
