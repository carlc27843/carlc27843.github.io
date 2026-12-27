#!/bin/sh
# Compile the placement core to wasm. Needs only clang and wasm-ld.
clang++ --target=wasm32 -O3 -ffast-math -msimd128 -nostdlib -fno-exceptions -fno-rtti -fvisibility=hidden -Wall \
  -Wl,--no-entry -Wl,--export-dynamic -Wl,-z,stack-size=262144 -o "${1:-core.wasm}" "$(dirname "$0")/core.cpp"
